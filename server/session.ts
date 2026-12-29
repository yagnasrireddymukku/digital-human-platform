import WebSocket from 'ws';
import type { Brain, ChatMessage } from './brain.ts';
import type { Config } from './config.ts';
import { Listener } from './listener.ts';
import { systemPrompt, type Persona } from './persona.ts';
import { spokenReply } from './reply.ts';
import { Speech, SPEECH_SAMPLE_RATE } from './speech.ts';

/** Messages to the browser. Binary frames are 16-bit mono PCM of the voice. */
type ServerMessage =
  | { type: 'ready'; seconds: number; sampleRate: number }
  | { type: 'thinking' }
  | { type: 'caption'; role: 'caller' | 'persona'; text: string }
  /** Drop any audio still queued: the caller interrupted. */
  | { type: 'stop' }
  | { type: 'ended'; reason: 'time' | 'idle' | 'error'; detail?: string };

interface Reply {
  speech: Speech;
  abort: AbortController;
  /** When the audio sent so far will finish playing (ms since epoch). */
  playsUntil: number;
  caption: string;
  timer?: NodeJS.Timeout;
}

/** Letters heard before we treat a sound as the caller interrupting. */
const INTERRUPT_LETTERS = 4;

/** One call: caller audio → transcript → AI model → cloned voice → caller. */
export class CallSession {
  private client: WebSocket;
  private config: Config;
  private persona: Persona;
  private brain: Brain;
  private listener: Listener;
  private spare: Speech;
  private reply: Reply | null = null;
  private history: ChatMessage[] = [];
  private system: string;
  private ended = false;
  private callTimer: NodeJS.Timeout;
  private idleTimer: NodeJS.Timeout | undefined;

  constructor(client: WebSocket, config: Config, persona: Persona, brain: Brain) {
    this.client = client;
    this.config = config;
    this.persona = persona;
    this.brain = brain;
    this.system = systemPrompt(persona);
    brain.warmUp?.(this.system).catch(() => {}); // A real problem shows up on the first answer.
    this.listener = new Listener(config, persona.languages, {
      onPartial: text => this.heardPartial(text),
      onTurn: text => this.heardTurn(text),
      onError: error => this.fail(error),
    });
    this.spare = new Speech(config);
    this.callTimer = setTimeout(() => this.end('time'), config.callSeconds * 1000);

    client.on('message', (data, isBinary) => {
      // Whole 16-bit samples only.
      if (isBinary && Buffer.isBuffer(data) && data.length % 2 === 0) this.listener.send(data);
    });
    client.on('close', () => this.dispose());
    client.on('error', () => this.dispose());

    this.send({ type: 'ready', seconds: config.callSeconds, sampleRate: SPEECH_SAMPLE_RATE });
    this.greet();
  }

  private greet(): void {
    // The Messages API expects the caller to go first.
    this.history.push({ role: 'user', content: '(The call has just connected.)' });
    const reply = this.openReply();
    this.speak(reply, this.persona.greeting.en);
    reply.speech.finish();
  }

  private heardPartial(text: string): void {
    if (!text.trim()) return;
    this.touch();
    const letters = text.match(/\p{L}/gu)?.length ?? 0;
    if (letters >= INTERRUPT_LETTERS && this.reply && this.reply.speech.durationMs > 0) this.interrupt();
  }

  private heardTurn(text: string): void {
    this.touch();
    // Also covers a caller who carries on talking while we are still thinking.
    this.interrupt();
    this.history.push({ role: 'user', content: text });
    this.send({ type: 'caption', role: 'caller', text });
    this.send({ type: 'thinking' });
    const reply = this.openReply();
    this.generate(reply).catch(error => {
      if (!reply.abort.signal.aborted) this.fail(error);
    });
  }

  private openReply(): Reply {
    const speech = this.spare.usable ? this.spare : new Speech(this.config);
    this.spare = new Speech(this.config);
    const reply: Reply = { speech, abort: new AbortController(), playsUntil: 0, caption: '' };
    this.reply = reply;
    speech.attach({
      onAudio: pcm => {
        const durationMs = (pcm.length / 2 / SPEECH_SAMPLE_RATE) * 1000;
        reply.playsUntil = Math.max(reply.playsUntil, Date.now()) + durationMs;
        if (this.client.readyState === WebSocket.OPEN) this.client.send(pcm);
        this.touch(reply.playsUntil);
      },
      // All audio has arrived; it is still playing for the caller.
      onEnd: () => { reply.timer = setTimeout(() => this.settle(reply), Math.max(0, reply.playsUntil - Date.now())); },
      onError: error => this.fail(error),
    });
    return reply;
  }

  private async generate(reply: Reply): Promise<void> {
    for await (const text of spokenReply(this.brain, this.system, this.history, reply.abort.signal)) {
      if (reply !== this.reply) return;
      this.speak(reply, text);
    }
    if (reply === this.reply) reply.speech.finish();
  }

  private speak(reply: Reply, text: string): void {
    reply.speech.say(text);
    reply.caption += text;
    this.send({ type: 'caption', role: 'persona', text: reply.caption.trim() });
  }

  /** Stops the current reply and remembers only the part the caller heard. */
  private interrupt(): void {
    const reply = this.reply;
    if (!reply) return;
    this.reply = null;
    clearTimeout(reply.timer);
    const heardMs = reply.speech.durationMs - Math.max(0, reply.playsUntil - Date.now());
    const heard = reply.speech.textHeardAfter(heardMs).trim();
    if (heard) this.history.push({ role: 'assistant', content: `${heard}…` });
    reply.abort.abort();
    reply.speech.cancel();
    this.send({ type: 'stop' });
  }

  /** The caller heard the whole reply. */
  private settle(reply: Reply): void {
    if (reply !== this.reply) return;
    this.reply = null;
    this.history.push({ role: 'assistant', content: reply.caption.trim() });
  }

  /** Restarts the "nobody is talking" countdown. */
  private touch(from = Date.now()): void {
    clearTimeout(this.idleTimer);
    if (this.ended) return;
    this.idleTimer = setTimeout(() => this.end('idle'), from - Date.now() + this.config.idleSeconds * 1000);
  }

  private send(message: ServerMessage): void {
    if (this.client.readyState === WebSocket.OPEN) this.client.send(JSON.stringify(message));
  }

  private fail(error: unknown): void {
    if (this.ended) return;
    const detail = error instanceof Error ? error.message : String(error);
    console.error('Call failed:', detail);
    this.end('error', detail);
  }

  private end(reason: 'time' | 'idle' | 'error', detail?: string): void {
    if (this.ended) return;
    this.send({ type: 'ended', reason, ...(this.config.isLocal && detail ? { detail } : {}) });
    this.dispose();
    this.client.close(1000);
  }

  private dispose(): void {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.callTimer);
    clearTimeout(this.idleTimer);
    clearTimeout(this.reply?.timer);
    this.reply?.abort.abort();
    this.reply?.speech.cancel();
    this.reply = null;
    this.spare.cancel();
    this.listener.close();
  }
}

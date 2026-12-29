import WebSocket from 'ws';
import type { Config } from './config.ts';

export const SPEECH_SAMPLE_RATE = 24000;
const KEEP_ALIVE_MS = 10_000; // ElevenLabs drops a connection after 20 s without a message.

export interface SpeechEvents {
  onAudio(pcm: Buffer): void;
  onEnd(): void;
  onError(error: Error): void;
}

/**
 * One spoken reply in the cloned voice (Eleven v4 Turbo).
 *
 * The dialogue WebSocket has no "cancel", so each reply gets its own
 * connection and interrupting it means dropping the connection. A Speech can
 * be created ahead of time so the next reply doesn't wait for a handshake.
 */
export class Speech {
  private config: Config;
  private socket: WebSocket;
  private outbox: string[] = [];
  private events: SpeechEvents | null = null;
  private failure: Error | null = null;
  /** All audio has arrived. */
  private complete = false;
  private over = false;
  private keepAlive: NodeJS.Timeout;
  private audioMs = 0;
  private charsVoiced = 0;
  private marks: { ms: number; chars: number }[] = [];
  private text = '';

  constructor(config: Config) {
    this.config = config;
    const url = new URL('/v1/text-to-dialogue/stream-input', config.elevenLabsWsUrl);
    url.search = new URLSearchParams({
      model_id: 'eleven_v4_turbo',
      output_format: `pcm_${SPEECH_SAMPLE_RATE}`,
      sync_alignment: 'true',
    }).toString();
    this.socket = new WebSocket(url, { headers: { 'xi-api-key': config.elevenLabsKey } });
    this.post({ voices: [config.voiceId], voice_settings: { stability: 0.5, similarity: 0.8 } });
    this.socket.on('open', () => { for (const m of this.outbox.splice(0)) this.socket.send(m); });
    this.socket.on('message', data => this.receive(data.toString()));
    this.socket.on('error', error => this.fail(error));
    this.socket.on('close', code => this.fail(new Error(`Speech closed (${code})`)));
    this.keepAlive = setInterval(() => this.post({ keep_alive: true }), KEEP_ALIVE_MS);
  }

  /** False once the connection has dropped, e.g. while waiting to be used. */
  get usable(): boolean { return !this.over; }
  get durationMs(): number { return this.audioMs; }

  attach(events: SpeechEvents): void {
    this.events = events;
    if (this.failure) events.onError(this.failure);
  }

  say(text: string): void {
    // Speak the first sentence at once; later ones flow on with natural prosody.
    const first = !this.text;
    this.text += text;
    this.post({
      inputs: [{ text: text.endsWith(' ') ? text : `${text} `, voice_id: this.config.voiceId, new_turn: false }],
      ...(first ? { flush: true } : {}),
    });
  }

  finish(): void {
    this.post({ close_socket: true });
  }

  cancel(): void {
    this.over = true;
    clearInterval(this.keepAlive);
    this.socket.terminate();
  }

  /** The part of the reply that had been voiced after `ms` of playback. */
  textHeardAfter(ms: number): string {
    if (this.complete && ms >= this.audioMs) return this.text;
    let chars = 0;
    if (this.charsVoiced) {
      let previous = { ms: 0, chars: 0 };
      for (const mark of this.marks) {
        if (mark.ms > ms) {
          chars = previous.chars + (mark.chars - previous.chars) * ((ms - previous.ms) / (mark.ms - previous.ms));
          break;
        }
        chars = mark.chars;
        previous = mark;
      }
    } else if (this.audioMs) {
      chars = this.text.length * Math.min(1, ms / this.audioMs);
    }
    if (chars >= this.text.length) return this.text;
    const cut = this.text.slice(0, Math.floor(chars));
    return cut.slice(0, Math.max(0, cut.lastIndexOf(' '))).trimEnd();
  }

  private post(message: object): void {
    if (this.over) return;
    const raw = JSON.stringify(message);
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(raw);
    else if (this.socket.readyState === WebSocket.CONNECTING) this.outbox.push(raw);
  }

  private receive(raw: string): void {
    if (this.over) return;
    const message = JSON.parse(raw) as {
      audio?: string; alignment?: { chars?: string[] } | null; is_final?: boolean; error?: string; message?: string;
    };
    if (message.error) return this.fail(new Error(`Speech ${message.error}: ${message.message ?? ''}`));
    if (message.audio) {
      const pcm = Buffer.from(message.audio, 'base64');
      this.audioMs += (pcm.length / 2 / SPEECH_SAMPLE_RATE) * 1000;
      this.charsVoiced += message.alignment?.chars?.length ?? 0;
      this.marks.push({ ms: this.audioMs, chars: this.charsVoiced });
      this.events?.onAudio(pcm);
    }
    if (message.is_final) {
      this.complete = true;
      this.cancel();
      this.events?.onEnd();
    }
  }

  private fail(error: Error): void {
    if (this.over) return;
    this.cancel();
    this.failure = error;
    this.events?.onError(error);
  }
}

import WebSocket from 'ws';
import type { Brain, ChatMessage, Language } from './brain.ts';
import type { Config } from './config.ts';
import { systemPrompt, type Persona, type Question } from './persona.ts';
import { askedLanguage, asksToRepeat, comingUp, findQuestion, saysYes } from './questions.ts';
import { spokenReply } from './reply.ts';
import { languageOf, type Voice } from './voice.ts';

const MAX_TURN_CHARS = 2000;

export const asLanguage = (value: unknown): Language => (value === 'hi' || value === 'te' ? value : 'en');

/** Everything said word for word on many calls, so its speech can be made ahead of time. */
export function readyMadeLines(persona: Persona): string[] {
  return [persona.greeting, ...persona.unknownAnswers.map(answer => answer.text),
    // The newest questions first, each with all its wordings, so that none has to repeat itself for long.
    ...persona.questions.toReversed().flatMap(question => [question.answer, ...question.otherAnswers ?? []])]
    .flatMap(text => persona.languages.map(language => text[language]));
}

/** The wording each answer had last on any call, so that the next call goes on from there. */
const lastWording = new WeakMap<Question, number>();
/** Counts on from call to call too. */
let unknowns = 0;

/**
 * A call where the caller's browser does the listening and speaking, so no
 * ElevenLabs key is needed. The two sides take turns: the browser listens once
 * a reply has been spoken or the caller has pressed Interrupt.
 */
export class BrowserSession {
  private client: WebSocket;
  private config: Config;
  private brain: Brain;
  private voice: Voice | undefined;
  private persona: Persona;
  private system: string;
  private history: ChatMessage[] = [];
  private reply: { text: string; abort: AbortController } | null = null;
  /** The page's number for the latest turn, sent back with everything said in answer to it. */
  private turn = 0;
  private ended = false;
  /** The latest question with a ready-made answer, for "say that in Telugu". */
  private last: Question | undefined;
  /** What the caller hears next if they accept what was just offered. */
  private offer: Question | undefined;
  /** Which wording of each answer this caller heard last. */
  private wordings = new Map<Question, number>();
  private callTimer: NodeJS.Timeout;
  private idleTimer: NodeJS.Timeout | undefined;

  constructor(client: WebSocket, config: Config, persona: Persona, brain: Brain, voice?: Voice, language: Language = 'en') {
    this.client = client;
    this.config = config;
    this.brain = brain;
    this.voice = voice;
    this.persona = persona;
    this.system = systemPrompt(persona);
    const warm = config.readyAnswers && brain.choose ? brain.choose(persona.questions, 'Hello') : brain.warmUp?.(this.system);
    warm?.catch(() => {}); // A real problem shows up on the first answer.
    this.callTimer = setTimeout(() => this.end('time'), config.callSeconds * 1000);
    client.on('message', data => this.receive(data.toString()));
    client.on('close', () => this.dispose());
    client.on('error', () => this.dispose());

    this.touch();
    this.send({ type: 'ready', seconds: config.callSeconds });
    this.history.push({ role: 'user', content: '(The call has just connected.)' });
    this.recite(persona.greeting[language]);
  }

  private receive(raw: string): void {
    let message: { type?: unknown; text?: unknown; heardChars?: unknown; language?: unknown; turn?: unknown };
    try { message = JSON.parse(raw) ?? {}; } catch { return; }
    this.touch();
    if (typeof message.turn === 'number') this.turn = message.turn;
    if (message.type === 'interrupt') {
      this.settle(typeof message.heardChars === 'number' ? Math.max(0, message.heardChars) : 0);
    } else if (message.type === 'turn' && typeof message.text === 'string' && message.text.trim()) {
      this.settle();
      const content = message.text.trim().slice(0, MAX_TURN_CHARS);
      // What the caller asks for comes first, then the script, then what the page heard.
      const wish = askedLanguage(content);
      const written = languageOf(content);
      const language = wish ? wish.language : written === 'en' ? asLanguage(message.language) : written;
      this.history.push({ role: 'user', content, language });
      this.answer(content, language, wish?.rest);
    }
  }

  /** `rest`: the question without "in Telugu", when the caller asked for a language. */
  private answer(question: string, language: Language, rest?: string): void {
    if (!this.config.readyAnswers) return void this.compose().catch(error => this.fail(error));
    const { questions } = this.persona;
    const offer = saysYes(question) ? this.offer : undefined;
    this.offer = undefined;
    const repeat = rest !== undefined && asksToRepeat(rest);
    const known = offer ?? findQuestion(questions, question) ?? (repeat ? this.last : rest && findQuestion(questions, rest));
    if (known) this.tell(known, language, repeat && known === this.last);
    else if (this.brain.choose) this.choose(repeat || !rest ? question : rest, language).catch(error => this.fail(error));
    else this.compose().catch(error => this.fail(error));
  }

  /** A caller hears every wording before one comes again, and a new call goes on from the last call. `again` keeps the wording. */
  private tell(asked: Question, language: Language, again = false): Promise<void> {
    const question = (asked.nextDate && comingUp(this.persona.questions)) || asked;
    this.last = question;
    const answers = [question.answer, ...question.otherAnswers ?? []];
    const before = this.wordings.get(question);
    const start = before !== undefined && again ? before : (before ?? lastWording.get(question) ?? Math.floor(Math.random() * answers.length)) + 1;
    // While the voice is still being prepared, only wordings that play at once are used.
    const order = answers.map((_, i) => (start + i) % answers.length);
    const wording = order.find(i => this.voice?.isReady?.(answers[i]![language]) ?? true) ?? order[0]!;
    this.wordings.set(question, wording);
    lastWording.set(question, wording);
    return this.recite(answers[wording]![language]);
  }

  /** Has the AI find the ready-made answer that fits, and says it. */
  private async choose(question: string, language: Language): Promise<void> {
    const reply = { text: '', abort: new AbortController() };
    this.reply = reply;
    try {
      const known = await this.brain.choose!(this.persona.questions, question, reply.abort.signal);
      if (reply !== this.reply) return;
      if (known) return await this.tell(known, language);
      const { unknownAnswers } = this.persona;
      const { text, next } = unknownAnswers[unknowns++ % unknownAnswers.length]!;
      this.offer = next;
      await this.recite(text[language]);
    } catch (error) {
      if (!reply.abort.signal.aborted) throw error;
    }
  }

  /** Says a ready-made text. */
  private async recite(text: string): Promise<void> {
    const reply = { text, abort: new AbortController() };
    this.reply = reply;
    await this.say(reply, text);
    if (reply === this.reply) this.send({ type: 'reply_end', turn: this.turn });
  }

  /** Has the AI write a reply, and says it sentence by sentence. */
  private async compose(): Promise<void> {
    const reply = { text: '', abort: new AbortController() };
    this.reply = reply;
    let spoken = Promise.resolve();
    try {
      for await (const text of spokenReply(this.brain, this.system, this.history, reply.abort.signal)) {
        if (reply !== this.reply) return;
        reply.text += text;
        // Writing the next sentence carries on while this one is turned into speech.
        spoken = spoken.then(() => this.say(reply, text));
      }
      await spoken;
      if (reply !== this.reply) return;
    } catch (error) {
      if (reply.abort.signal.aborted) return;
      throw error;
    }
    this.touch();
    this.send({ type: 'reply_end', turn: this.turn });
  }

  /** Sends one sentence, with its audio when there is a cloned voice. */
  private async say(reply: { abort: AbortController }, text: string): Promise<void> {
    let audio: string | undefined;
    if (this.voice) {
      try {
        audio = (await this.voice.speak(text, reply.abort.signal)).toString('base64');
      } catch (error) {
        if (reply.abort.signal.aborted) return;
        console.error('The browser voice is standing in:', error instanceof Error ? error.message : error);
      }
    }
    if (reply !== this.reply) return;
    this.touch();
    this.send({ type: 'say', turn: this.turn, text, ...(audio ? { audio } : {}) });
  }

  /** Records the last reply as the caller heard it: all of it, or up to an interruption. */
  private settle(heardChars = Infinity): void {
    const reply = this.reply;
    if (!reply) return;
    this.reply = null;
    reply.abort.abort();
    const cut = heardChars < reply.text.length;
    const heard = reply.text.slice(0, heardChars).trim();
    if (heard) this.history.push({ role: 'assistant', content: cut ? `${heard}…` : heard });
  }

  /** Restarts the "nobody is talking" countdown. */
  private touch(): void {
    clearTimeout(this.idleTimer);
    if (!this.ended) this.idleTimer = setTimeout(() => this.end('idle'), this.config.idleSeconds * 1000);
  }

  private send(message: object): void {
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
    this.reply?.abort.abort();
  }
}

import type Anthropic from '@anthropic-ai/sdk';
import { availableParallelism } from 'node:os';
import type { Question } from './persona.ts';

export type Language = 'en' | 'hi' | 'te';
/** `language` is the one the caller wants the answer in, when known. */
export interface ChatMessage { role: 'user' | 'assistant'; content: string; language?: Language }

/** Whatever writes the replies: Claude, or a model running on this computer. */
export interface Brain {
  /** Yields the reply as it is written. */
  write(system: string, messages: ChatMessage[], signal: AbortSignal): AsyncIterable<string>;
  /** Called as a call connects, so the first answer isn't slow. */
  warmUp?(system: string): Promise<void>;
  /**
   * Finds the question that means what the caller said. Used only with
   * READY_ANSWERS=true, where the local AI speaks ready-made answers only.
   */
  choose?(questions: Question[], said: string, signal?: AbortSignal): Promise<Question | undefined>;
}

export class ClaudeBrain implements Brain {
  private client: Anthropic;
  private model: string;

  constructor(client: Anthropic, model: string) {
    this.client = client;
    this.model = model;
  }

  async *write(system: string, messages: ChatMessage[], signal: AbortSignal): AsyncGenerator<string> {
    const stream = this.client.beta.messages.stream({
      model: this.model,
      max_tokens: 8000,
      output_config: { effort: 'low' }, // Quick replies matter most on a call.
      system,
      cache_control: { type: 'ephemeral' },
      messages: withLanguageReminders(messages),
      // If a safety check declines a request, let the recommended fallback model answer.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    }, { signal });

    let empty = true;
    for await (const event of stream) {
      if (event.type !== 'content_block_delta' || event.delta.type !== 'text_delta') continue;
      if (event.delta.text.trim()) empty = false;
      yield event.delta.text;
    }
    if (empty) {
      const { stop_reason } = await stream.finalMessage();
      if (stop_reason === 'refusal') yield "I'd rather not go into that one. What else is on your mind?";
    }
  }
}

const REPLY_IN: Record<Language, string> = { en: 'English', hi: 'Hindi, in Devanagari script', te: 'Telugu, in Telugu script' };

/** Small models drift into English unless each message names the language. */
function withLanguageReminders(messages: ChatMessage[]): { role: 'user' | 'assistant'; content: string }[] {
  return messages.map(({ role, content, language }) => ({
    role, content: language ? `${content}\n(Reply only in ${REPLY_IN[language]}.)` : content,
  }));
}

/** A model served by Ollama (https://ollama.com) on this computer. */
export class LocalBrain implements Brain {
  private url: string;
  private model: string;

  constructor(url: string, model: string) {
    this.url = url;
    this.model = model;
  }

  /** Loads the model, which Ollama unloads after half a day unused, and reads the instructions. */
  async warmUp(system: string): Promise<void> {
    await (await this.request([{ role: 'system', content: system }, { role: 'user', content: 'Hello' }], undefined, { num_predict: 1 })).text();
  }

  /** Writing one number takes under a second, where writing an answer and turning it into speech takes 5 to 10. */
  async choose(questions: Question[], said: string, signal?: AbortSignal): Promise<Question | undefined> {
    const list = questions.map(({ ask, also }, i) => `${i + 1}. ${[ask.en, ...(also?.en ?? [])].slice(0, 4).join(' / ')}`);
    const system = `Callers talk to the founder of a visual effects studio. Match what the caller says, in English, Hindi or Telugu, to the question below that means the same or whose answer would settle it.

0. None of these
${list.join('\n')}

Write only the number. If no question fits, write 0.`;
    const response = await this.request([{ role: 'system', content: system }, { role: 'user', content: `Caller: ${said}` }], signal, { num_predict: 4, temperature: 0 }, false);
    const { message } = await response.json() as { message?: { content?: string } };
    return questions[parseInt(message?.content ?? '', 10) - 1];
  }

  async *write(system: string, messages: ChatMessage[], signal: AbortSignal): AsyncGenerator<string> {
    const turns = withLanguageReminders(messages);
    const latest = turns.at(-1);
    // Without this, a small model recites the approved answers word for word.
    if (latest) latest.content += "\n(Talk to this caller naturally in new words. Keep the facts, but don't copy sentences from the approved answers.)";
    const response = await this.request([{ role: 'system', content: system }, ...turns], signal, { num_predict: 300, temperature: 0.6 });
    let buffer = '';
    for await (const part of response.body!.pipeThrough(new TextDecoderStream())) {
      const lines = (buffer + part).split('\n');
      buffer = lines.pop()!;
      for (const line of lines) {
        if (!line.trim()) continue;
        const { message, error } = JSON.parse(line) as { message?: { content?: string }; error?: string };
        if (error) throw new Error(`The local AI stopped: ${error}`);
        if (message?.content) yield message.content;
      }
    }
  }

  private async request(messages: { role: string; content: string }[], signal: AbortSignal | undefined, options: object, stream = true): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(`${this.url}/api/chat`, {
        method: 'POST',
        signal,
        body: JSON.stringify({
          model: this.model,
          messages,
          stream,
          think: false,
          keep_alive: '12h',
          // num_gpu 0 uses the processor: small or old graphics cards fail with these models.
          options: { num_gpu: 0, num_thread: Math.min(16, Math.ceil(availableParallelism() / 2)), num_ctx: 16384, ...options },
        }),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new Error("The local AI isn't running. Open Ollama from the Start menu, then try again.");
    }
    if (!response.ok) throw new Error(`The local AI could not answer: ${(await response.text()).slice(0, 200)}`);
    return response;
  }
}

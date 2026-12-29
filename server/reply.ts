import type { Brain, ChatMessage } from './brain.ts';
import { plainSpeech, takeSpeakable } from './sentences.ts';

/** Asks for the next reply and yields it in pieces ready to be spoken. */
export async function* spokenReply(brain: Brain, system: string, messages: ChatMessage[], signal: AbortSignal): AsyncGenerator<string> {
  let buffer = '';
  let spoken = false;
  for await (const text of brain.write(system, messages, signal)) {
    buffer += text;
    const [ready, rest] = takeSpeakable(buffer, !spoken);
    if (!plainSpeech(ready).trim()) continue;
    buffer = rest;
    spoken = true;
    yield plainSpeech(ready);
  }
  if (plainSpeech(buffer).trim()) {
    spoken = true;
    yield plainSpeech(buffer);
  }
  if (!spoken) throw new Error('The AI returned no words');
}

// Lets the owner see the call screen before a key exists. Cannot listen or reply.
import { Speaker } from './speaker.js';

const EXPLANATION = "This is only a preview. I can't hear you yet. Add your Claude key on the first page, and we can have a real conversation.";

export class Preview {
  #handlers;
  #greeting;
  #speaker = new Speaker();
  #closed = false;

  constructor(handlers, greeting) { this.#handlers = handlers; this.#greeting = greeting; }

  async start() {
    for (const text of [this.#greeting, EXPLANATION]) {
      await this.#speaker.say(text, () => this.#handlers.onState('speaking'));
      if (this.#closed) return;
    }
    this.#handlers.onState('preview');
  }

  setMuted() {}
  wake() {}

  hangUp() {
    this.#closed = true;
    this.#speaker.cancel();
    this.#handlers.onEnd('hangup');
  }
}

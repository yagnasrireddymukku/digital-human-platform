// Listens to the caller in every language at once and works out which one they
// spoke, so nobody has to choose a language first.
import { callerWords } from './echo.js';
import { pickLanguage } from './language.js';

const Recognition = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;
/** This long without a new word means the caller has finished. */
const PAUSE_MS = 800;
const RESTART_MS = 150;

const split = text => text.trim().split(/\s+/).filter(Boolean);

export class Ears {
  static supported = Boolean(Recognition);

  #handlers;
  #languages;
  #usual;
  #together;
  #tracks = [];
  #sessions = new Map(); // language -> { recognition, before, words, skip }; the first `skip` words are echo
  #reply = null; // While a reply is being given: { language, text }
  #speaking = false;
  #words = ''; // Everything heard so far, to notice when it changes.
  #pause;

  /**
   * `together`: whether this device can run several recognisers at once. Without
   * that, only the usual language is heard.
   * handlers: onActive(), onSpeech(), onTurn(text, language), onFailure(reason)
   */
  constructor(handlers, languages, usual, together) {
    this.#handlers = handlers;
    this.#languages = languages;
    this.#usual = usual;
    this.#together = together;
  }

  /** True while the caller is in the middle of saying something. */
  get speaking() { return this.#speaking; }

  /** Starts afresh. During a reply, `reply` tells its echo apart from the caller. */
  listen(microphone, reply = null) {
    this.stop();
    this.#reply = reply;
    if (this.#together && !this.#tracks.length) this.#tracks = this.#languages.map(() => microphone.clone());
    for (const [i, language] of (this.#together ? this.#languages : [this.#usual]).entries()) {
      this.#sessions.set(language, { before: [], words: [], skip: 0 });
      this.#open(language, this.#together ? this.#tracks[i] : undefined);
    }
  }

  /** Follows a reply as more of it is said. */
  follow(reply) { this.#reply = reply; }

  stop() {
    clearTimeout(this.#pause);
    this.#speaking = false;
    this.#words = '';
    const sessions = [...this.#sessions.values()];
    this.#sessions.clear();
    for (const { recognition } of sessions) recognition?.abort();
  }

  close() {
    this.stop();
    for (const track of this.#tracks) track.stop();
    this.#tracks = [];
  }

  #open(language, track) {
    const session = this.#sessions.get(language);
    const recognition = session.recognition = new Recognition();
    const current = () => this.#sessions.get(language)?.recognition === recognition;
    recognition.lang = `${language}-IN`;
    recognition.interimResults = recognition.continuous = true;
    recognition.onresult = event => {
      if (!current()) return;
      session.words = split([...event.results].map(result => result[0].transcript).join(' '));
      this.#handlers.onActive();
      this.#consider();
    };
    recognition.onerror = event => {
      if (!current()) return;
      if (event.error === 'not-allowed') this.#handlers.onFailure('blocked');
      else if (['network', 'service-not-allowed', 'language-not-supported'].includes(event.error)) this.#handlers.onFailure('unsupported');
      else if (event.error === 'audio-capture' || event.error === 'aborted') {
        if (this.#together) this.#alone();
        else if (event.error === 'audio-capture') this.#handlers.onFailure('missing');
      }
      // "no-speech" is normal; onend starts listening again.
    };
    recognition.onend = () => setTimeout(() => {
      if (!current()) return;
      session.before = [...session.before, ...session.words];
      session.words = [];
      this.#open(language, track);
    }, RESTART_MS);
    try {
      if (track) recognition.start(track);
      else recognition.start();
    } catch {
      if (this.#together) this.#alone();
    }
  }

  /** This browser can't listen in several languages at once: hear the usual one. */
  #alone() {
    this.#together = false;
    this.listen(null, this.#reply);
  }

  #heard(language) {
    const { before, words, skip } = this.#sessions.get(language);
    return [...before, ...words].slice(skip).join(' ');
  }

  #consider() {
    if (this.#reply) {
      // The reply's own language hears its echo as words that can be recognised.
      const own = this.#sessions.has(this.#reply.language) ? this.#reply.language : this.#usual;
      const words = callerWords(this.#heard(own), this.#reply.text);
      if (!words) return this.#skipEcho();
      const session = this.#sessions.get(own);
      session.skip = session.before.length + session.words.length - split(words).length;
      this.#reply = null;
    }
    const heard = this.#all();
    // Chrome repeats the same words when it has made up its mind; that isn't more speech.
    const words = Object.values(heard).join('|').toLowerCase().replace(/[^\p{L}\p{M}\p{N}|]/gu, '');
    if (!/[^|]/.test(words) || words === this.#words) return;
    this.#words = words;
    if (!this.#speaking) {
      this.#speaking = true;
      this.#handlers.onSpeech();
    }
    clearTimeout(this.#pause);
    this.#pause = setTimeout(() => this.#finish(), PAUSE_MS);
  }

  /** Only echo so far. The newest words stay: they may be the start of something the caller says. */
  #skipEcho() {
    for (const session of this.#sessions.values()) {
      session.skip = Math.max(0, session.before.length + session.words.length - 2);
    }
  }

  #all() { return Object.fromEntries([...this.#sessions.keys()].map(language => [language, this.#heard(language)])); }

  #finish() {
    const heard = this.#all();
    const language = pickLanguage(heard, this.#usual);
    const text = heard[language] || Object.values(heard).find(Boolean);
    this.#usual = language;
    this.#speaking = false;
    if (text) this.#handlers.onTurn(text, language);
  }
}

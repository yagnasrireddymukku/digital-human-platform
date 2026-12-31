// A call where this browser turns speech into text and speaks the replies.
// Without a microphone the greeting still plays, and one can be connected during the call.
// Same interface as Call, plus interrupt(), openMicrophone() and levels().
import { Ears } from './ears.js';
import { languageOf, Speaker } from './speaker.js';

// Phones can't listen while they speak, so there the caller taps the photo to cut in.
const isPhone = /Android|iPhone|iPad|Mobile/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

export class BrowserCall {
  #handlers;
  #language;
  #socket;
  #speaker;
  #ears = null;
  #languages;
  #microphone = null;
  #phase = 'connecting'; // connecting, speaking, thinking, listening
  #said = ''; // The whole reply, including what is still waiting to be spoken.
  #question = ''; // The caller's latest turn, until the reply to it starts.
  #muted = false;
  #waiting = 0; // Pieces not yet spoken.
  #replyEnded = false;
  #turn = 0; // Numbers each turn, so late pieces of an earlier reply can be told apart.
  #ignoring = false; // True after an interruption, until the next turn is sent.
  #closed = false;
  #plugged = () => this.openMicrophone();

  /**
   * `languages`: what the persona speaks; `language`: what to greet in.
   * handlers: onReady(seconds), onState(state), onMissingVoice(language),
   * onMicrophone(), onNoMicrophone(reason), onEnd(reason, detail)
   */
  constructor(handlers, languages, language) {
    this.#handlers = handlers;
    this.#languages = languages;
    this.#language = language;
    this.#speaker = new Speaker(handlers.onMissingVoice);
  }

  async start() {
    this.#speaker.unlock();
    await this.openMicrophone();
    if (this.#closed) return this.#release();
    navigator.mediaDevices?.addEventListener('devicechange', this.#plugged);
    this.#socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/call?language=${this.#language}`);
    this.#socket.onmessage = event => this.#receive(JSON.parse(event.data));
    this.#socket.onclose = event => this.#finish(event.code === 4001 ? 'busy' : 'dropped');
  }

  /** Also runs during a call: when a device is plugged in, or the caller tries again. */
  async openMicrophone() {
    if (this.#ears || this.#closed) return;
    if (!Ears.supported || !navigator.mediaDevices) return this.#stopHearing('unsupported');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        // "all" also removes voices played by Windows itself, not only by this page.
        audio: { echoCancellation: { ideal: 'all' }, noiseSuppression: true, autoGainControl: true },
      });
    } catch (error) {
      return this.#stopHearing(error.name === 'NotAllowedError' ? 'blocked' : 'missing');
    }
    if (this.#ears || this.#closed) return stream.getTracks().forEach(track => track.stop());
    [this.#microphone] = stream.getAudioTracks();
    if (isPhone) this.#microphone.stop(); // Only the permission was needed.
    else this.#microphone.onended = () => this.#stopHearing('missing');
    this.#ears = new Ears({
      onActive: () => this.#send({ type: 'active' }), // Keeps the server from ending the call as idle.
      onSpeech: () => this.#cutIn(),
      onTurn: (text, language) => this.#takeTurn(text, language),
      onFailure: reason => this.#stopHearing(reason),
    }, this.#languages, this.#language, !isPhone);
    this.#handlers.onMicrophone();
    this.#listen();
  }

  #stopHearing(reason) {
    if (this.#closed) return;
    this.#ears?.close();
    this.#microphone?.stop();
    this.#ears = this.#microphone = null;
    this.#handlers.onNoMicrophone(reason);
  }

  setMuted(muted) {
    this.#muted = muted;
    this.#listen();
  }

  /** Stops the reply at once and listens. */
  interrupt() {
    if (this.#phase !== 'speaking' && this.#phase !== 'thinking') return;
    this.#cutIn();
    this.#question = '';
    this.#listen();
  }

  levels(count) { return this.#speaker.levels(count); }

  wake() {}
  hangUp() { this.#finish('hangup'); }

  #receive(message) {
    if (this.#closed) return;
    if (message.type === 'ready') this.#handlers.onReady(message.seconds);
    else if (message.type === 'ended') this.#finish(message.reason, message.detail);
    else if (this.#ignoring || message.turn !== this.#turn) return;
    else if (message.type === 'say') {
      this.#said += message.text;
      this.#ears?.follow(this.#reply(message.text));
      this.#speaker.say(message.text, () => this.#beginSpeaking(), message.audio);
      this.#waiting += 1;
      this.#speaker.after(() => {
        this.#waiting -= 1;
        if (!this.#waiting && !this.#replyEnded) this.#handlers.onState('thinking'); // More is on its way.
      });
    } else if (message.type === 'reply_end') {
      this.#replyEnded = true;
      this.#speaker.after(() => {
        this.#setPhase('listening');
        if (!this.#ears?.speaking) this.#listen();
      });
    }
  }

  #reply(text = this.#said) { return { text: this.#said, language: languageOf(text) }; }

  #beginSpeaking() {
    this.#send({ type: 'active' });
    this.#question = '';
    const greeting = this.#phase === 'connecting';
    this.#setPhase('speaking');
    if (greeting || isPhone) this.#listen(); // Otherwise it has been listening since the caller's turn.
  }

  /** The caller, or a tap, stops the reply. */
  #cutIn() {
    if (this.#closed || this.#phase === 'listening') return;
    this.#ignoring = true;
    this.#send({ type: 'interrupt', heardChars: this.#speaker.heardChars });
    this.#speaker.cancel();
    this.#setPhase('listening');
  }

  #setPhase(phase) {
    this.#phase = phase;
    this.#handlers.onState(phase);
  }

  /** Listens afresh, in the way that suits what is happening now. */
  #listen() {
    if (!this.#ears) return;
    const replying = this.#phase === 'speaking' || this.#phase === 'thinking';
    if (this.#closed || this.#muted || this.#phase === 'connecting' || (replying && isPhone)) return this.#ears.stop();
    this.#ears.listen(this.#microphone, replying ? this.#reply() : null);
  }

  /** Sends something that the persona will reply to. */
  #takeTurn(text, language) {
    // Someone who only paused, and carried on before the reply began, is still asking the same thing.
    this.#question = `${this.#question} ${text}`.trim();
    this.#language = language;
    this.#ignoring = this.#replyEnded = false;
    this.#said = '';
    this.#waiting = 0;
    this.#speaker.reset();
    this.#setPhase('thinking');
    this.#turn += 1;
    this.#send({ type: 'turn', text: this.#question, language, turn: this.#turn });
    this.#listen();
  }

  #send(message) {
    if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(JSON.stringify(message));
  }

  #finish(reason, detail) {
    if (this.#closed) return;
    this.#closed = true;
    this.#release();
    this.#handlers.onEnd(reason, detail);
  }

  #release() {
    navigator.mediaDevices?.removeEventListener('devicechange', this.#plugged);
    this.#ears?.close();
    this.#microphone?.stop();
    this.#speaker.close();
    this.#socket?.close();
  }
}

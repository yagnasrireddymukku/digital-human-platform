// The browser's built-in voices, for browser-voice calls and the preview.
const PREFERRED = { en: /prabhat/i, hi: /madhur/i, te: /mohan/i }; // Male Indian voices in Microsoft Edge.

export function languageOf(text) {
  if (/\p{Script=Telugu}/u.test(text)) return 'te';
  if (/\p{Script=Devanagari}/u.test(text)) return 'hi';
  return 'en';
}

async function loadVoices() {
  if (speechSynthesis.getVoices().length) return;
  await Promise.race([
    new Promise(done => speechSynthesis.addEventListener('voiceschanged', done, { once: true })),
    new Promise(done => setTimeout(done, 1500)),
  ]);
}

function pickVoice(language) {
  const voices = speechSynthesis.getVoices().filter(voice => voice.lang.toLowerCase().startsWith(language));
  return voices.find(voice => PREFERRED[language].test(voice.name))
    ?? voices.find(voice => /[-_]IN$/i.test(voice.lang))
    ?? voices[0] ?? null;
}

export class Speaker {
  #queue = Promise.resolve();
  #run = 0;
  #finished = 0;
  #current = 0;
  #utterance; // Kept so the browser can't discard it mid-sentence.
  #onMissingVoice;
  #audio = null;
  #stopAudio = null;
  #analyser = null;

  constructor(onMissingVoice = () => {}) { this.#onMissingVoice = onMissingVoice; }

  /** Characters of the current reply spoken so far. */
  get heardChars() { return this.#finished + this.#current; }

  /** How loud each of `count` parts of the voice is now, 0 to 1. Null when the browser's own voice speaks. */
  levels(count) {
    if (!this.#analyser || !this.#stopAudio) return null;
    const sound = new Uint8Array(this.#analyser.frequencyBinCount);
    this.#analyser.getByteFrequencyData(sound);
    // A voice is mostly low notes, so the parts are narrow there and wider towards the high ones.
    const edge = i => i + Math.floor(sound.length * .5 * (i / count) ** 1.8);
    return Array.from({ length: count }, (_, i) => {
      const part = sound.slice(edge(i), edge(i + 1));
      return part.reduce((sum, value) => sum + value, 0) / part.length / 255;
    });
  }

  /** Starts counting a new reply. */
  reset() { this.#finished = this.#current = 0; }

  /** Queues text; resolves when it has been spoken or cancelled. `onStart` runs as it begins. */
  say(text, onStart, pcm) {
    const run = this.#run;
    this.#queue = this.#queue.then(async () => {
      if (!pcm) await loadVoices();
      if (run !== this.#run) return;
      onStart?.();
      await (pcm ? this.#play(pcm, text.length) : this.#speak(text));
      if (run !== this.#run) return;
      this.#finished += text.length;
      this.#current = 0;
    });
    return this.#queue;
  }

  /** Runs `done` once everything queued so far has been spoken, unless cancelled. */
  after(done) {
    const run = this.#run;
    this.#queue = this.#queue.then(() => { if (run === this.#run) done(); });
  }

  cancel() {
    this.#run += 1;
    speechSynthesis.cancel();
    this.#stopAudio?.();
  }

  /** Call from a click, before any audio arrives: browsers block sound otherwise. */
  unlock() {
    this.#audio ??= new AudioContext();
    this.#audio.resume();
  }

  close() {
    this.cancel();
    this.#audio?.close();
  }

  /** Plays base64 24 kHz 16-bit audio made by the server. */
  #play(pcm, characters) {
    const samples = new Int16Array(Uint8Array.from(atob(pcm), byte => byte.charCodeAt(0)).buffer);
    const buffer = this.#audio.createBuffer(1, samples.length, 24000);
    buffer.copyToChannel(Float32Array.from(samples, sample => sample / 32768), 0);
    const source = new AudioBufferSourceNode(this.#audio, { buffer });
    if (!this.#analyser) {
      this.#analyser = new AnalyserNode(this.#audio, { fftSize: 512, smoothingTimeConstant: .75 });
      this.#analyser.connect(this.#audio.destination);
    }
    source.connect(this.#analyser);
    const started = this.#audio.currentTime;
    const progress = setInterval(() => {
      this.#current = Math.min(characters, Math.round((this.#audio.currentTime - started) / buffer.duration * characters));
    }, 100);
    return new Promise(done => {
      source.onended = () => { clearInterval(progress); this.#stopAudio = null; done(); };
      this.#stopAudio = () => source.stop();
      source.start();
    });
  }

  #speak(text) {
    const language = languageOf(text);
    const voice = pickVoice(language);
    if (!voice) this.#onMissingVoice(language);
    return new Promise(done => {
      const utterance = this.#utterance = new SpeechSynthesisUtterance(text);
      if (voice) utterance.voice = voice;
      utterance.lang = voice?.lang ?? `${language}-IN`;
      utterance.onboundary = event => { this.#current = event.charIndex; };
      utterance.onend = utterance.onerror = done;
      speechSynthesis.speak(utterance);
    });
  }
}

// The live call: microphone up, voice down, over one WebSocket.

/** Small cushion so network jitter doesn't break the voice. */
const CUSHION_SECONDS = 0.12;

export class Call {
  #handlers;
  #audio;
  #mic;
  #socket;
  #sources = new Set();
  #playhead = 0;
  #sampleRate = 24000;
  #closed = false;

  /** handlers: onReady(seconds), onState(state), onEnd(reason, detail) */
  constructor(handlers) { this.#handlers = handlers; }

  /** Must run inside a tap: phones only allow audio to start from one. */
  async start() {
    this.#audio = new AudioContext();
    this.#audio.resume();
    try {
      this.#mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      await this.#audio.audioWorklet.addModule('/mic-worklet.js');
    } catch (error) {
      this.#release();
      if (this.#closed) return; // Hung up while still connecting.
      throw error;
    }
    if (this.#closed) return this.#release();

    this.#socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/call`);
    this.#socket.binaryType = 'arraybuffer';
    this.#socket.onopen = () => this.#sendMic();
    this.#socket.onmessage = event => this.#receive(event.data);
    this.#socket.onclose = event => this.#finish(event.code === 4001 ? 'busy' : 'dropped');
    this.#mic.getAudioTracks()[0].onended = () => this.#finish('mic');
  }

  /** Muting sends silence, which also lets a half-finished sentence end. */
  setMuted(muted) {
    for (const track of this.#mic?.getAudioTracks() ?? []) track.enabled = !muted;
  }

  /** A phone call or lock screen can pause audio; any tap brings it back. */
  wake() { if (!this.#closed && this.#audio?.state !== 'running') this.#audio?.resume(); }

  hangUp() { this.#finish('hangup'); }

  #sendMic() {
    const source = this.#audio.createMediaStreamSource(this.#mic);
    const worklet = new AudioWorkletNode(this.#audio, 'mic-capture', { channelCount: 1, channelCountMode: 'explicit' });
    worklet.port.onmessage = ({ data }) => {
      if (this.#socket.readyState === WebSocket.OPEN) this.#socket.send(data);
    };
    source.connect(worklet).connect(this.#audio.destination); // Outputs silence; keeps the node running.
  }

  #receive(data) {
    if (data instanceof ArrayBuffer) return this.#play(data);
    const message = JSON.parse(data);
    switch (message.type) {
      case 'ready':
        this.#sampleRate = message.sampleRate;
        this.#handlers.onReady(message.seconds);
        break;
      case 'thinking': this.#handlers.onState('thinking'); break;
      case 'stop': this.#stopPlayback(); break;
      case 'ended': this.#finish(message.reason, message.detail); break;
    }
  }

  #play(pcm) {
    const samples = new Int16Array(pcm);
    const buffer = this.#audio.createBuffer(1, samples.length, this.#sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i += 1) channel[i] = samples[i] / 32768;

    const source = this.#audio.createBufferSource();
    source.buffer = buffer;
    source.connect(this.#audio.destination);
    source.onended = () => {
      this.#sources.delete(source);
      if (!this.#sources.size && !this.#closed) this.#handlers.onState('listening');
    };
    if (!this.#sources.size) {
      this.#playhead = this.#audio.currentTime + CUSHION_SECONDS;
      this.#handlers.onState('speaking');
    }
    this.#playhead = Math.max(this.#playhead, this.#audio.currentTime);
    source.start(this.#playhead);
    this.#playhead += buffer.duration;
    this.#sources.add(source);
  }

  #stopPlayback() {
    for (const source of this.#sources) { source.onended = null; source.stop(); }
    this.#sources.clear();
    this.#handlers.onState('listening');
  }

  #finish(reason, detail) {
    if (this.#closed) return;
    this.#closed = true;
    this.#release();
    this.#handlers.onEnd(reason, detail);
  }

  #release() {
    this.#socket?.close();
    for (const track of this.#mic?.getTracks() ?? []) track.stop();
    if (this.#audio && this.#audio.state !== 'closed') this.#audio.close();
  }
}

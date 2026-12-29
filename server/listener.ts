import WebSocket from 'ws';
import type { Config } from './config.ts';

export interface ListenerEvents {
  /** Words heard so far in the current turn; may still change. */
  onPartial(text: string): void;
  /** The caller finished a turn. */
  onTurn(text: string): void;
  onError(error: Error): void;
}

/** About five seconds of 50 ms chunks, held while the connection opens. */
const MAX_PENDING_CHUNKS = 100;

/** Live transcription of the caller (ElevenLabs Scribe v3 Live). */
export class Listener {
  private socket: WebSocket;
  private events: ListenerEvents;
  private ready = false;
  private closed = false;
  private pending: Buffer[] = [];

  constructor(config: Config, languages: string[], events: ListenerEvents) {
    this.events = events;
    const url = new URL('/v1/speech-to-text/realtime', config.elevenLabsWsUrl);
    url.search = new URLSearchParams({
      model_id: 'scribe_v3_live',
      audio_format: 'pcm_16000',
      commit_strategy: 'turn_prediction',
      end_of_turn_threshold: '0.85',
      // Short answers ("yes", "no thanks") would otherwise wait for the long silence limit.
      end_of_turn_silence_ms: '500',
      vad_silence_threshold_secs: '1.5',
    }).toString();
    // Limiting detection to the persona's languages makes it more reliable.
    url.searchParams.set('language_code', languages[0]!);
    for (const code of languages.slice(1)) url.searchParams.append('secondary_languages', code);

    this.socket = new WebSocket(url, { headers: { 'xi-api-key': config.elevenLabsKey } });
    this.socket.on('message', data => this.receive(data.toString()));
    this.socket.on('error', error => this.fail(error));
    this.socket.on('close', code => this.fail(new Error(`Transcription closed (${code})`)));
  }

  send(pcm: Buffer): void {
    if (this.closed) return;
    if (!this.ready) {
      if (this.pending.length < MAX_PENDING_CHUNKS) this.pending.push(pcm);
      return;
    }
    this.socket.send(JSON.stringify({
      message_type: 'input_audio_chunk',
      audio_base_64: pcm.toString('base64'),
      commit: false,
      sample_rate: 16000,
    }));
  }

  close(): void {
    this.closed = true;
    this.socket.terminate();
  }

  private receive(raw: string): void {
    if (this.closed) return;
    const message = JSON.parse(raw) as { message_type?: string; text?: string; error?: string };
    switch (message.message_type) {
      case 'session_started':
        this.ready = true;
        for (const chunk of this.pending.splice(0)) this.send(chunk);
        break;
      case 'partial_transcript':
        this.events.onPartial(message.text ?? '');
        break;
      case 'committed_transcript':
        if (message.text?.trim()) this.events.onTurn(message.text.trim());
        break;
      default:
        if (message.error) this.fail(new Error(`Transcription ${message.message_type}: ${message.error}`));
    }
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.close();
    this.events.onError(error);
  }
}

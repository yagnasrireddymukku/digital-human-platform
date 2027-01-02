// Stand-ins for ElevenLabs and Claude that follow their documented message formats.
import Anthropic from '@anthropic-ai/sdk';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import { ClaudeBrain } from '../server/brain.ts';
import type { Config } from '../server/config.ts';
import type { Persona } from '../server/persona.ts';

export const listen = (server: Server): Promise<number> =>
  new Promise(done => server.listen(0, '127.0.0.1', () => done((server.address() as AddressInfo).port)));

const every = (text: string) => ({ en: text, hi: text, te: text });
export const persona: Persona = {
  name: 'Test Person', brand: 'b', tagline: every('t'), bio: every('b'), topics: { en: ['x'], hi: ['x'], te: ['x'] }, invitation: every('i'), languages: ['en', 'hi', 'te'],
  greeting: { en: 'Hello there, good to hear from you.', hi: 'नमस्ते।', te: 'నమస్తే.' },
  unknownAnswers: [{ text: { en: 'Ask about me?', hi: 'मेरे बारे में?', te: 'నా గురించి?' } }],
  questions: [{ ask: { en: 'Who are you?', hi: 'आप कौन हैं?', te: 'మీరు ఎవరు?' }, answer: { en: 'Part one. Part two.', hi: 'पहला।', te: 'మొదటిది.' } }], speakingStyle: 's', usesOwnVoice: true, consentConfirmed: true, knowledge: '', portraitPath: null,
};
persona.unknownAnswers[0]!.next = persona.questions[0];

export class FakeElevenLabs {
  sttUrls: string[] = [];
  spoken: string[] = [];
  audioReceived = 0;
  msPerChar = 1;
  tone = false;
  private stt: WebSocket | null = null;
  server = createServer();

  constructor() {
    const sockets = new WebSocketServer({ server: this.server });
    sockets.on('connection', (socket, request) => {
      if (request.url!.startsWith('/v1/speech-to-text/realtime')) this.listen(socket, request.url!);
      else this.speak(socket);
    });
  }

  hear(kind: 'partial' | 'committed', text: string): void {
    this.stt!.send(JSON.stringify({ message_type: `${kind}_transcript`, text }));
  }

  private listen(socket: WebSocket, url: string): void {
    this.stt = socket;
    this.sttUrls.push(url);
    socket.send(JSON.stringify({ message_type: 'session_started', session_id: '1', config: {} }));
    socket.on('message', raw => {
      const message = JSON.parse(raw.toString());
      if (message.message_type === 'input_audio_chunk') this.audioReceived += Buffer.from(message.audio_base_64, 'base64').length;
    });
  }

  private speak(socket: WebSocket): void {
    let registered = false;
    socket.on('message', raw => {
      const message = JSON.parse(raw.toString());
      if (!registered) {
        if (message.voices?.length !== 1) return socket.close(1008);
        registered = true;
        return;
      }
      for (const { text } of message.inputs ?? []) {
        this.spoken.push(text);
        const samples = Math.round(text.length * this.msPerChar * 24);
        const pcm = Buffer.alloc(samples * 2);
        if (this.tone) for (let i = 0; i < samples; i += 1) pcm.writeInt16LE(Math.round(9000 * Math.sin(i / 20) * Math.abs(Math.sin(i / 3000))), i * 2);
        socket.send(JSON.stringify({ audio: pcm.toString('base64'), alignment: { chars: [...text] } }));
      }
      if (message.close_socket) { socket.send(JSON.stringify({ is_final: true })); socket.close(); }
    });
  }
}

export class FakeClaude {
  replies: string[] = [];
  requests: any[] = [];
  server = createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += part;
    this.requests.push(JSON.parse(body));
    const text = this.replies.shift() ?? 'All right.';
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    emit('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    emit('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    for (const word of text.split(/(?<= )/)) emit('content_block_delta', { index: 0, delta: { type: 'text_delta', text: word } });
    emit('content_block_stop', { index: 0 });
    emit('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } });
    emit('message_stop', {});
    response.end();
  });
}

export async function startFakes() {
  const eleven = new FakeElevenLabs();
  const claude = new FakeClaude();
  const [elevenPort, claudePort] = await Promise.all([listen(eleven.server), listen(claude.server)]);
  const config: Config = {
    port: 0, host: '127.0.0.1', isLocal: true, callSeconds: 60, maxCalls: 1, idleSeconds: 30, anthropicModel: 'claude-opus-5-6', localModel: '', ollamaUrl: '', voiceEngine: '', readyAnswers: true,
    elevenLabsKey: 'secret-key', voiceId: 'voice', elevenLabsWsUrl: `ws://127.0.0.1:${elevenPort}`,
  };
  const anthropic = new Anthropic({ apiKey: 'test', baseURL: `http://127.0.0.1:${claudePort}`, maxRetries: 0 });
  return { eleven, claude, config, brain: new ClaudeBrain(anthropic, config.anthropicModel), localBrain: false };
}

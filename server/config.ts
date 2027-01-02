export interface Config {
  port: number;
  host: string;
  /** Only reachable from this computer, so setup help may be shown. */
  isLocal: boolean;
  callSeconds: number;
  maxCalls: number;
  idleSeconds: number;
  anthropicModel: string;
  /** A model name in Ollama. Writes the replies when there is no Claude key. */
  localModel: string;
  ollamaUrl: string;
  /** Folder with the voice model and reference clip. When set, replies are spoken in the cloned voice. */
  voiceEngine: string;
  /** True plays the prepared answers in questions.json. False has the AI write every reply, with those answers as its facts. */
  readyAnswers: boolean;
  elevenLabsKey: string;
  voiceId: string;
  /** Overridable for a regional ElevenLabs endpoint, and for tests. */
  elevenLabsWsUrl: string;
}

function positive(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number, got "${raw}"`);
  return value;
}

export function loadConfig(): Config {
  const host = process.env.HOST || '127.0.0.1';
  return {
    port: positive('PORT', 3000),
    host,
    isLocal: ['127.0.0.1', 'localhost', '::1'].includes(host),
    callSeconds: positive('CALL_MINUTES', 15) * 60,
    maxCalls: positive('MAX_CALLS', 3),
    idleSeconds: 90,
    anthropicModel: process.env.ANTHROPIC_MODEL || 'claude-opus-5-6',
    localModel: process.env.LOCAL_MODEL || '',
    ollamaUrl: process.env.OLLAMA_URL || 'http://127.0.0.1:11434',
    voiceEngine: process.env.VOICE_ENGINE || '',
    readyAnswers: process.env.READY_ANSWERS === 'true',
    elevenLabsKey: process.env.ELEVENLABS_API_KEY || '',
    voiceId: process.env.ELEVENLABS_VOICE_ID || '',
    elevenLabsWsUrl: process.env.ELEVENLABS_WS_URL || 'wss://api.elevenlabs.io',
  };
}

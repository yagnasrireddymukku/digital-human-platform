import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { WebSocketServer } from 'ws';
import type { Brain } from './brain.ts';
import { asLanguage, BrowserSession } from './browser-session.ts';
import type { Config } from './config.ts';
import { checkKey, KEY_NAMES, saveKey, type KeyService } from './keys.ts';
import type { Persona } from './persona.ts';
import { CallSession } from './session.ts';
import type { Voice } from './voice.ts';

const PUBLIC_DIR = resolve(import.meta.dirname, '../public');
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
};
const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Permissions-Policy': 'microphone=(self), camera=(), geolocation=()',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

export interface AppOptions {
  config: Config;
  persona: Persona;
  brain: Brain;
  /** The replies are written on this computer, not by Claude. */
  localBrain: boolean;
  /** The cloned voice, for browser-mode calls. Without it the browser's voice speaks. */
  voice?: Voice;
  /**
   * studio: ElevenLabs listens and speaks. browser: the caller's browser does.
   * null: calls are off.
   */
  mode: 'studio' | 'browser' | null;
  /** What the owner can still add, shown only on their own computer. */
  setup: (KeyService | 'consent')[];
  envFile: string;
}

export function createApp({ config, persona, brain, localBrain, voice, mode, setup, envFile }: AppOptions): Server {
  const publicPersona = JSON.stringify({
    name: persona.name, brand: persona.brand, tagline: persona.tagline, bio: persona.bio, topics: persona.topics, invitation: persona.invitation,
    languages: persona.languages, greeting: persona.greeting,
    callSeconds: config.callSeconds, mode, localBrain,
    // The setup checklist is for the owner's own computer, never for visitors.
    setup: config.isLocal && !mode ? setup : [],
  });

  const server = createServer(async (request, response) => {
    if (request.method === 'POST' && request.url === '/api/keys' && config.isLocal) {
      return receiveKey(request, response, envFile);
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return void response.writeHead(405).end();
    let path: string;
    try { path = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname); }
    catch { return void response.writeHead(400).end(); }

    if (path === '/api/persona') {
      response.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return void response.end(publicPersona);
    }
    if (path === '/portrait') return sendFile(response, persona.portraitPath ?? join(PUBLIC_DIR, 'placeholder.svg'));


    const file = resolve(PUBLIC_DIR, `.${path === '/' ? '/index.html' : path}`);
    if (!file.startsWith(PUBLIC_DIR + sep)) return void response.writeHead(404).end();
    return sendFile(response, file);
  });

  const calls = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  server.on('upgrade', (request, socket, head) => {
    const refuse = (status: string) => { socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`); };
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== '/call') return refuse('404 Not Found');
    // Other websites must not be able to start calls on this account.
    if (!isSameOrigin(request)) return refuse('403 Forbidden');
    if (!mode) return refuse('503 Service Unavailable');

    calls.handleUpgrade(request, socket, head, client => {
      if (calls.clients.size > config.maxCalls) return client.close(4001, 'busy');
      if (mode === 'studio') new CallSession(client, config, persona, brain);
      else new BrowserSession(client, config, persona, brain, voice, asLanguage(url.searchParams.get('language')));
    });
  });
  return server;
}

function isSameOrigin(request: IncomingMessage): boolean {
  try { return new URL(request.headers.origin ?? '').host === request.headers.host; } catch { return false; }
}

/** Saves an API key pasted on the setup page. Only the owner's own computer can reach this. */
async function receiveKey(request: IncomingMessage, response: ServerResponse, envFile: string): Promise<void> {
  const reply = (status: number, error: string | null) => {
    response.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json' }).end(JSON.stringify({ error }));
  };
  // The host check stops another website from reaching this through a fake domain name.
  const host = (request.headers.host ?? '').replace(/:\d+$/, '');
  if (!isSameOrigin(request) || !['localhost', '127.0.0.1', '[::1]'].includes(host)) return reply(403, 'Not allowed');
  let body = '';
  for await (const part of request) {
    body += part;
    if (body.length > 2000) return reply(413, 'Too long');
  }
  let service: unknown, key: unknown;
  try { ({ service, key } = JSON.parse(body)); } catch { return reply(400, 'Not valid JSON'); }
  if (typeof service !== 'string' || !Object.hasOwn(KEY_NAMES, service) || typeof key !== 'string') return reply(400, 'Missing key');

  const problem = await checkKey(service as KeyService, key.trim());
  if (problem) return reply(422, problem);
  // Answer first: saving the file restarts the app under "npm run dev".
  response.on('finish', () => saveKey(envFile, service as KeyService, key.trim()));
  reply(200, null);
}

async function sendFile(response: ServerResponse, file: string): Promise<void> {
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return void response.writeHead(404, SECURITY_HEADERS).end('Not found');
  response.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': info.size,
    'Cache-Control': extname(file) === '.woff2' ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  createReadStream(file).on('error', () => response.destroy()).pipe(response);
}

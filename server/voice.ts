import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Language } from './brain.ts';

/** Turns the persona's replies into speech in their own cloned voice. */
export interface Voice {
  /** Returns 24 kHz 16-bit mono PCM. */
  speak(text: string, signal: AbortSignal): Promise<Buffer>;
  /** Whether this text plays without a wait. */
  isReady?(text: string): boolean;
}

export function languageOf(text: string): Language {
  if (/\p{Script=Telugu}/u.test(text)) return 'te';
  if (/\p{Script=Devanagari}/u.test(text)) return 'hi';
  return 'en';
}

/** More steps sound more natural but take longer; only speech made ahead of time can afford them. */
const LIVE_STEPS = 8;
const PREPARED_STEPS = 16;

/** Runs the voice model in voice-engine/ as a helper program on this computer. */
export class LocalVoice implements Voice {
  private engine: string;
  private url: string;
  private ready: Promise<void>;
  /** The file of each text whose speech is on disk. */
  private prepared = new Map<string, string>();

  constructor(engine: string, port: number) {
    this.engine = engine;
    this.url = `http://127.0.0.1:${port}/speak`;
    // python/ is complete and works on any Windows computer; env/ only where it was made.
    const own = join(engine, 'python/python.exe');
    const python = process.platform === 'win32' && existsSync(own) ? own
      : join(engine, 'env', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    const script = resolve(import.meta.dirname, '../scripts/voice_server.py');
    // It stops by itself when this program ends, because its input closes.
    const helper = spawn(python, ['-X', 'utf8', script, String(port), engine], { stdio: ['pipe', 'pipe', 'pipe'] });
    let log = '';
    helper.stderr.on('data', data => { log = (log + data).slice(-1000); });
    this.ready = new Promise((done, failed) => {
      helper.stdout.on('data', data => { if (String(data).includes('ready')) done(); });
      helper.on('error', failed);
      helper.on('exit', code => {
        console.error(`The voice helper stopped (code ${code}). ${log}`);
        failed(new Error('The voice helper stopped'));
      });
    });
    this.ready.catch(() => {}); // Reported to each caller of speak().
  }

  /**
   * Makes speech ahead of time, so it plays without a wait. It is kept on disk
   * and made again only when the text or the sample of the voice changes.
   */
  async prepare(texts: string[]): Promise<void> {
    const folder = join(this.engine, 'prepared');
    mkdirSync(folder, { recursive: true });
    const samples = new Map<Language, Buffer>();
    const missing: [text: string, file: string][] = [];
    // Everything on disk is usable at once, before the slow work on what is new.
    for (const text of texts.map(text => text.trim())) {
      const language = languageOf(text);
      if (!samples.has(language)) samples.set(language, readFileSync(join(this.engine, `reference-${language}.wav`)));
      const file = join(folder, `${createHash('sha256').update(samples.get(language)!).update(`${PREPARED_STEPS} ${text}`).digest('hex').slice(0, 32)}.pcm`);
      if (existsSync(file)) this.prepared.set(text, file);
      else missing.push([text, file]);
    }
    for (const [text, file] of missing) {
      writeFileSync(file, await this.speak(text, new AbortController().signal, PREPARED_STEPS));
      this.prepared.set(text, file);
    }
  }

  isReady(text: string): boolean {
    return this.prepared.has(text.trim());
  }

  async speak(text: string, signal: AbortSignal, steps = LIVE_STEPS): Promise<Buffer> {
    const prepared = this.prepared.get(text.trim());
    if (prepared) return readFile(prepared);
    await this.ready;
    const response = await fetch(this.url, { method: 'POST', body: JSON.stringify({ text: text.trim(), language: languageOf(text), steps }), signal });
    if (!response.ok) throw new Error(`The voice helper answered ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  }
}

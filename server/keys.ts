import Anthropic from '@anthropic-ai/sdk';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export const KEY_NAMES = { claude: 'ANTHROPIC_API_KEY', elevenlabs: 'ELEVENLABS_API_KEY' } as const;
export type KeyService = keyof typeof KEY_NAMES;

/** Returns what is wrong with the key, or null when the service accepts it. */
export async function checkKey(service: KeyService, key: string): Promise<string | null> {
  if (!/^[\w-]{20,300}$/.test(key)) return "That doesn't look like an API key. Copy the whole key and paste it again.";
  try {
    if (service === 'claude') {
      await new Anthropic({ apiKey: key, maxRetries: 1, timeout: 15_000 }).models.list({ limit: 1 });
    } else {
      const response = await fetch('https://api.elevenlabs.io/v1/user', { headers: { 'xi-api-key': key }, signal: AbortSignal.timeout(15_000) });
      // A key limited to certain features is also refused here, but still works for calls.
      if (response.status === 401 && !(await response.text()).includes('missing_permissions')) {
        return 'ElevenLabs did not accept this key. Check it, or create a new one.';
      }
    }
    return null;
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) return 'Claude did not accept this key. Check it, or create a new one.';
    return "The key couldn't be checked. Check your internet connection and try again.";
  }
}

export function setEnvValue(contents: string, name: string, value: string): string {
  const line = `${name}=${value}`;
  const pattern = new RegExp(`^${name}=.*$`, 'm');
  return pattern.test(contents) ? contents.replace(pattern, () => line) : `${contents.trimEnd()}\n${line}\n`.trimStart();
}

export function saveKey(envFile: string, service: KeyService, key: string): void {
  const contents = existsSync(envFile) ? readFileSync(envFile, 'utf8') : '';
  writeFileSync(envFile, setEnvValue(contents, KEY_NAMES[service], key));
}

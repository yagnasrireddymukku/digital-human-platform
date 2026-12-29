// Creates an ElevenLabs instant voice clone from one or more recordings.
import { openAsBlob } from 'node:fs';
import { basename, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadPersona } from '../server/persona.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { 'they-consented': { type: 'boolean', default: false }, 'clean-noise': { type: 'boolean', default: false } },
});

if (!positionals.length || !values['they-consented']) {
  console.error(`Usage: npm run clone-voice -- --they-consented voice-samples/recording.mp3

  --they-consented  You confirm this person agreed to have their voice cloned.
  --clean-noise     Remove background noise first. Skip it for clean recordings.

Best results: one to two minutes of one person speaking clearly, with no music or echo.`);
  process.exit(1);
}
const key = process.env.ELEVENLABS_API_KEY;
if (!key) {
  console.error('Add ELEVENLABS_API_KEY to .env first.');
  process.exit(1);
}

const form = new FormData();
form.set('name', loadPersona(resolve(import.meta.dirname, '../persona')).name);
if (values['clean-noise']) form.set('remove_background_noise', 'true');
for (const file of positionals) form.append('files', await openAsBlob(file), basename(file));

const response = await fetch('https://api.elevenlabs.io/v1/voices/add', {
  method: 'POST', headers: { 'xi-api-key': key }, body: form,
});
if (!response.ok) {
  console.error(`ElevenLabs refused the request (${response.status}): ${await response.text()}`);
  process.exit(1);
}
const voice = await response.json() as { voice_id: string; requires_verification: boolean };
console.log(`Voice created. Add this line to .env:\n\nELEVENLABS_VOICE_ID=${voice.voice_id}\n\nThen set "usesOwnVoice" to true in persona/persona.json.`);
if (voice.requires_verification) console.log('\nElevenLabs wants this voice verified first: open it under My Voices on elevenlabs.io.');

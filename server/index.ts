import Anthropic from '@anthropic-ai/sdk';
import { resolve } from 'node:path';
import { createApp, type AppOptions } from './app.ts';
import { ClaudeBrain, LocalBrain } from './brain.ts';
import { loadConfig } from './config.ts';
import { readyMadeLines } from './browser-session.ts';
import { LocalVoice } from './voice.ts';
import { loadPersona, systemPrompt } from './persona.ts';

const config = loadConfig();
const persona = loadPersona(resolve(import.meta.dirname, '../persona'));

const hasBrain = Boolean(config.localModel || process.env.ANTHROPIC_API_KEY);
const hasElevenLabs = Boolean(config.elevenLabsKey && config.voiceId);
// Private tests on this computer may go ahead. Going public needs the person's
// written consent first.
const needsConsent = !persona.consentConfirmed && !config.isLocal;

const setup: AppOptions['setup'] = [];
if (!process.env.ANTHROPIC_API_KEY) setup.push('claude');
if (!hasElevenLabs && !config.voiceEngine) setup.push('elevenlabs');
if (!persona.consentConfirmed) setup.push('consent');
const mode = !hasBrain || needsConsent ? null : hasElevenLabs && !config.voiceEngine ? 'studio' : 'browser';

// The placeholder only lets the page load during setup; calls stay off until the real key is set.
const claude = new ClaudeBrain(new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY || 'not-configured' }), config.anthropicModel);
// A Claude key wins over the local model, which is the free option.
const local = config.localModel && !process.env.ANTHROPIC_API_KEY ? new LocalBrain(config.ollamaUrl, config.localModel) : null;
const warmingUp = mode === 'studio' || !config.readyAnswers ? local?.warmUp(systemPrompt(persona)) : local?.choose(persona.questions, 'Hello');
warmingUp?.then(() => console.log(`The local AI (${config.localModel}) is ready.`), error => console.error(error.message));

const voice = config.voiceEngine && mode === 'browser' ? new LocalVoice(resolve(import.meta.dirname, '..', config.voiceEngine), config.port + 1) : undefined;
// Replies written during the call can't be made ahead of time; the greeting can.
const knownLines = config.readyAnswers ? readyMadeLines(persona) : persona.languages.map(language => persona.greeting[language]);
voice?.prepare(knownLines).then(() => console.log('The cloned voice is ready.'), error => console.error(error.message));

createApp({ config, persona, brain: local ?? claude, localBrain: Boolean(local), voice, mode, setup, envFile: resolve(import.meta.dirname, '../.env') }).listen(config.port, config.host, () => {
  console.log(`${persona.name}: http://${config.isLocal ? 'localhost' : config.host}:${config.port}`);
  if (!persona.portraitPath) console.log('No photo yet: add persona/portrait.jpg (or .png, .webp)');
  if (mode === 'studio') console.log('Calls are on, with the ElevenLabs voice.');
  if (mode === 'browser' && !voice) console.log("Calls are on, with the browser's voice. Add ELEVENLABS_API_KEY for the studio voice.");
  if (!hasBrain) console.log('Calls are off: paste your Claude key on the page, or set ANTHROPIC_API_KEY or LOCAL_MODEL in .env.');
  if (needsConsent) console.log(`Calls are off: once you hold ${persona.name}'s written consent, set consentConfirmed to true in persona/persona.json.`);
});

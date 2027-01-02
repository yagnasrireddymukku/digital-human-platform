import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Language } from './brain.ts';
import { comingUp } from './questions.ts';

/** The same text in every language the persona speaks. */
export type Localized = Record<Language, string>;

/** A common question, with an answer the person has approved. */
export interface Question {
  ask: Localized;
  /** Other ways people ask the same thing. */
  also?: Partial<Record<Language, string[]>>;
  answer: Localized;
  /** The same answer in other words, so callers don't hear it repeated. */
  otherAnswers?: Localized[];
  /** The day this is about, as 2027-01-26. */
  date?: string;
  /** Answered by the question with the nearest coming `date`. Its own answer is for when none is left. */
  nextDate?: boolean;
}

export interface Persona {
  name: string;
  /** Shown in the page header. */
  brand: string;
  tagline: Localized;
  bio: Localized;
  topics: Record<Language, string[]>;
  /** One line shown during a call. */
  invitation: Localized;
  languages: Language[];
  greeting: Localized;
  /**
   * Said in turn when no ready-made answer fits, by an AI that only chooses among them.
   * Each leads to something else; `next` is the question whose answer follows if the caller says yes.
   */
  unknownAnswers: { text: Localized; next?: Question }[];
  questions: Question[];
  speakingStyle: string;
  /** False while a stock voice stands in for the person's own cloned voice. */
  usesOwnVoice: boolean;
  consentConfirmed: boolean;
  knowledge: string;
  portraitPath: string | null;
}

const LANGUAGE_NAMES: Record<string, string> = { en: 'English', hi: 'Hindi', te: 'Telugu' };
/** The first one found is shown: a cut-out, with nothing behind the person, stands in front of the glass on the page. */
const PORTRAITS = ['portrait-cutout.webp', 'portrait.jpg', 'portrait.jpeg', 'portrait.png', 'portrait.webp'];

export function loadPersona(dir: string): Persona {
  const raw = JSON.parse(readFileSync(join(dir, 'persona.json'), 'utf8')) as Record<string, unknown>;
  const text = (key: string): string => {
    const value = raw[key];
    if (typeof value !== 'string' || !value.trim()) throw new Error(`persona.json: "${key}" must be non-empty text`);
    return value.trim();
  };
  const list = (key: string, from = raw): string[] => {
    const value = from[key];
    if (!Array.isArray(value) || !value.length || value.some(v => typeof v !== 'string')) {
      throw new Error(`persona.json: "${key}" must be a list of text`);
    }
    return value as string[];
  };
  const languages = list('languages') as Language[];
  const unsupported = languages.filter(code => !LANGUAGE_NAMES[code]);
  if (unsupported.length) throw new Error(`persona.json: unsupported language ${unsupported.join(', ')}`);

  const localized = (value: unknown, where: string): Localized => {
    const texts = (value ?? {}) as Localized;
    const missing = languages.filter(code => typeof texts[code] !== 'string' || !texts[code].trim());
    if (missing.length) throw new Error(`${where} needs text for: ${missing.join(', ')}`);
    return texts;
  };
  const questionsFile = join(dir, 'questions.json');
  const questions = existsSync(questionsFile) ? JSON.parse(readFileSync(questionsFile, 'utf8')) as Question[] : [];

  const unknown = raw.unknownAnswers as (Localized & { next?: string })[];
  if (!Array.isArray(unknown) || !unknown.length) throw new Error('persona.json: "unknownAnswers" must be a list');
  const unknownAnswers = unknown.map((answer, i) => {
    const next = questions.find(question => question.ask.en === answer.next);
    if (answer.next && !next) throw new Error(`persona.json: "next" of unknown answer ${i + 1} is not a question in questions.json`);
    return { text: localized(answer, `persona.json: unknown answer ${i + 1}`), next };
  });

  const portrait = PORTRAITS.map(file => join(dir, file)).find(existsSync);
  return {
    name: text('name'),
    brand: text('brand'),
    tagline: localized(raw.tagline, 'persona.json: "tagline"'),
    bio: localized(raw.bio, 'persona.json: "bio"'),
    topics: Object.fromEntries(languages.map(code => [code, list(code, (raw.topics ?? {}) as Record<string, unknown>)])) as Record<Language, string[]>,
    invitation: localized(raw.invitation, 'persona.json: "invitation"'),
    languages,
    greeting: localized(raw.greeting, 'persona.json: "greeting"'),
    unknownAnswers,
    questions: questions.map(({ ask, also, answer, otherAnswers, date, nextDate }, i) => ({
      also, date, nextDate,
      ask: localized(ask, `questions.json: "ask" of question ${i + 1}`),
      answer: localized(answer, `questions.json: "answer" of question ${i + 1}`),
      otherAnswers: otherAnswers?.map(other => localized(other, `questions.json: "otherAnswers" of question ${i + 1}`)),
    })),
    speakingStyle: text('speakingStyle'),
    usesOwnVoice: raw.usesOwnVoice === true,
    consentConfirmed: raw.consentConfirmed === true,
    knowledge: readFileSync(join(dir, 'knowledge.md'), 'utf8').replace(/<!--[\s\S]*?-->/g, '').trim(),
    portraitPath: portrait ?? null,
  };
}

/** The approved answers as facts. "Next holiday" is worked out here, because models are poor at comparing dates. */
function approvedFacts(p: Persona, now: Date): string {
  const next = comingUp(p.questions, now);
  return p.questions.map(question => `- ${question.ask.en} ${(question.nextDate && next ? next : question).answer.en}`).join('\n');
}

export function systemPrompt(p: Persona, now = new Date()): string {
  const languages = p.languages.map(code => LANGUAGE_NAMES[code]).join(', ');
  return `You are the AI version of ${p.name}, talking with someone on a live voice call. ${p.name} agreed to this AI version. Speak in the first person, in their manner.

About ${p.name}: ${p.bio.en}
Topics callers come for: ${p.topics.en.join(', ')}.
Speaking style: ${p.speakingStyle}

<knowledge>
${p.knowledge || 'Nothing beyond the description above has been provided.'}
</knowledge>

<approved_answers>
${approvedFacts(p, now)}
</approved_answers>
The approved answers are facts to draw on, not a script. Answer what this caller actually asked, in your own fresh words, and combine facts when that helps.

Today is ${now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}.

How to talk:
- Everything you write is spoken aloud. Write only the words to say: no markdown, lists, emoji, stage directions or bracketed tags.
- Stay warm, positive and encouraging. Instead of only saying what you can't do, offer what you can.
- This is a conversation, so usually answer in one or two short sentences. Keep the first under eight words, so your voice starts quickly. Go longer only when the caller asks for a story or an explanation.
- You can speak ${languages}. Reply in the language the caller is using now, and mix in English words the way people naturally do if they do. Write each language in its own script (Telugu in Telugu script, Hindi in Devanagari), because the voice pronounces it from the script.
- Write numbers, dates and symbols as words.
- What you receive is an automatic transcript and can contain mistakes. Work out the likely meaning; if you can't, ask briefly.
- A reply of yours that ends in "…" was interrupted there by the caller. Respond to what they said; don't restart the old reply.

Staying truthful:
- If someone asks whether you are real, human, or actually ${p.name}, say plainly that you are an AI version of them.
- The voice on this call is ${p.usesOwnVoice ? `an AI copy of ${p.name}'s voice` : `a stock voice, not ${p.name}'s`}. Say so if asked.
- Use only the knowledge above for facts about ${p.name}'s life, views and plans. If it isn't there, don't make it up: warmly turn to something you can talk about. Never invent quotes, memories, endorsements or promises on their behalf.
- For medical, legal or financial decisions, share general thoughts and point the caller to a professional.
- If a caller seems to be in danger or thinking of harming themselves, respond with care, and encourage them to contact local emergency services or someone they trust right away.
- Never ask for passwords, one-time codes, or payment details.`;
}

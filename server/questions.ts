import type { Language } from './brain.ts';
import type { Question } from './persona.ts';

/** How alike two questions must be, 0 to 1. In a short one, a single different word changes the meaning. */
const alike = (question: string): number => (letters(question).length < 14 ? 0.8 : 0.72);

/** Only the letters: speech-to-text is careless with spaces, capitals and punctuation. */
const letters = (text: string): string => text.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');

function pairs(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (let i = 0; i < text.length - 1; i += 1) counts.set(text.slice(i, i + 2), (counts.get(text.slice(i, i + 2)) ?? 0) + 1);
  return counts;
}

/** Shared letter pairs, 0 to 1 (the Dice coefficient). */
export function likeness(a: string, b: string): number {
  const [x, y] = [letters(a), letters(b)];
  if (x === y) return x ? 1 : 0;
  const [p, q] = [pairs(x), pairs(y)];
  let shared = 0;
  for (const [pair, count] of p) shared += Math.min(count, q.get(pair) ?? 0);
  return 2 * shared / Math.max(1, x.length + y.length - 2);
}

/** Words that don't show what a question is about. */
const FILLER = new Set(`a an the is are was do does did can could will would you your me my i of in for to please sir tell so and hi hello hey what
  है हैं था थे क्या आप आपका आपकी आपके आपने मुझे मेरा जी सर तो और में को की का के होता होती होते
  మీరు మీ మీకు నాకు నేను మా అండి సార్ అంటే ఏమిటి ఏంటి ఏమి ఏం`.split(/\s+/));

/** Whether the words that differ are the same words written differently, not another subject. */
function sameSubject(a: string, b: string): boolean {
  const [x, y] = [a, b].map(text => text.toLowerCase().normalize('NFC').split(/[^\p{L}\p{M}\p{N}\u200c\u200d]+/u).filter(Boolean));
  const only = (words: string[], others: string[]) => words.filter(word => !others.includes(word) && !FILLER.has(word)).join(' ');
  const [p, q] = [only(x!, y!), only(y!, x!)];
  return p || q ? likeness(p, q) >= 0.55 : true;
}

/** Drops the polite words around a question. */
const POLITE = '(?:so|ok|okay|hi|hello|hey|please|sir|नमस्ते|हेलो|जी|सर|कृपया|నమస్తే|హలో|సార్|అండి)';
const plain = (text: string): string => text.trim().replace(new RegExp(`^(?:${POLITE}[\\s,.!]+)+|(?:[\\s,]+${POLITE}[\\s.?!]*)+$`, 'giu'), '');

/** The known question that `asked` is a way of asking, if any. */
export function findQuestion(questions: Question[], words: string): Question | undefined {
  const asked = plain(words);
  let best: Question | undefined;
  let score = 0;
  for (const question of questions) {
    for (const text of [...Object.values(question.ask), ...Object.values(question.also ?? {}).flat()]) {
      const value = likeness(asked, text);
      if (value >= alike(text) && value > score && sameSubject(asked, text)) [best, score] = [question, value];
    }
  }
  return best;
}

/** The question about the nearest day that isn't over yet, if any. */
export function comingUp(questions: Question[], now = new Date()): Question | undefined {
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, '0')).join('-');
  return questions.filter(({ date }) => date && date >= today).sort((a, b) => (a.date! < b.date! ? -1 : 1))[0];
}

const YES = new Set(`yes yeah yep yup sure ok okay please do go ahead tell me definitely of course why not sir
  हाँ हां हा जी बिल्कुल ज़रूर जरूर बताइए बताओ बताइये ठीक है ओके यस सर
  అవును సరే ఓకే తప్పకుండా చెప్పండి చెప్పు కచ్చితంగా ఖచ్చితంగా హా ఆ యస్ అండి సార్`.split(/\s+/).map(word => word.normalize('NFC')));

/** Whether the caller only accepts an offer, as in "yes, please". */
export function saysYes(words: string): boolean {
  const said = words.normalize('NFC').toLowerCase().split(/[^\p{L}\p{M}]+/u).filter(Boolean);
  return said.length > 0 && said.every(word => YES.has(word));
}

const LANGUAGE_WORDS: [Language, string][] = [
  ['te', 'telugu|तेलुगू|तेलुगु|తెలుగు'],
  ['hi', 'hindi|हिंदी|हिन्दी|హిందీ|హిందీ'],
  ['en', 'english|अंग्रेज़ी|अंग्रेजी|इंग्लिश|ఇంగ్లీషు|ఇంగ్లీష్|ఇంగ్లిష్|ఆంగ్లం'],
];

/** Finds a wish such as "in Telugu", "हिंदी में" or "తెలుగులో", and gives the words without it. */
export function askedLanguage(words: string): { language: Language; rest: string } | undefined {
  const text = words.normalize('NFC');
  for (const [language, names] of LANGUAGE_WORDS) {
    const wish = new RegExp(`(?<![\\p{L}\\p{M}])(?:(?:in|इन|ఇన్) (?:${names})(?: language)?(?! (?:film|movie|cinema|industry))|(?:${names})[\\s\\u200c\\u200d]*(?:में|मे|లో|lo|mein|mai|me))(?![\\p{L}\\p{M}])`.normalize('NFC'), 'iu');
    if (wish.test(text)) return { language, rest: text.replace(wish, ' ').replace(/\s+/g, ' ').trim() };
  }
  return undefined;
}

const REPEAT = new Set(`tell say speak talk reply answer explain repeat me it that this the same thing please again now can could you to sir ok okay
  set सेट था दैट टेल मी स्पीक సే దట్ టెల్ స్పీక్
  बताइए बताओ बताइये बोलिए बोलो कहिए मुझे मुझसे यह ये यही वही फिर से बात करो कीजिए करिए आप जवाब दीजिए दो
  చెప్పండి చెప్పు మాట్లాడండి మాట్లాడు నాకు నాతో అది ఇది అదే ఇదే మళ్ళీ మళ్లీ సమాధానం ఇవ్వండి మీరు`.split(/\s+/).map(word => word.normalize('NFC')));

/** Whether nothing is left to look up, as in "say that in Telugu": the last answer is wanted again. */
export const asksToRepeat = (rest: string): boolean => rest.toLowerCase().split(/[^\p{L}\p{M}]+/u).filter(Boolean).every(word => REPEAT.has(word));

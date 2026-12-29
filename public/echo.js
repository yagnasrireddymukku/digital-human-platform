// Tells the caller's words apart from the persona's own voice coming back
// through the microphone, by comparing what was heard with what is being said.

/** Enough on their own to stop the reply. */
const STOP_WORDS = new Set(['stop', 'wait', 'excuse', 'listen', 'रुको', 'रुकिए', 'रुकिये', 'सुनो', 'सुनिए', 'सुनिये', 'ఆగు', 'ఆగండి', 'వినండి']);
/** People say these to show they are following, not to take over. */
const NODS = new Set(['yes', 'yeah', 'yep', 'ok', 'okay', 'right', 'hmm', 'mm', 'mhm', 'uh', 'um', 'ah', 'oh', 'हाँ', 'हां', 'जी', 'ठीक', 'अच्छा', 'అవును', 'సరే', 'ఆహా']);

const split = text => text.normalize('NFC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

function similar(a, b) {
  const allowed = Math.floor(Math.min(a.length, b.length) / 3);
  if (!allowed || Math.abs(a.length - b.length) > allowed) return a === b;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length] <= allowed;
}

/**
 * Returns the part of `heard` that the caller said over the reply `said`, or ''
 * while there is only echo, a nod, or a single unclear word.
 */
export function callerWords(heard, said) {
  const saidWords = split(said);
  const joined = saidWords.join('');
  const isNew = word => !/\p{N}/u.test(word) // "two thousand eight" comes back as "2008".
    && !(word.length > 2 && joined.includes(word)) && !saidWords.some(other => similar(word, other));

  const words = heard.trim().split(/\s+/).filter(word => split(word).length);
  const fresh = words.map(word => split(word).some(part => !NODS.has(part) && isNew(part)));
  const start = words.findIndex((word, i) => fresh[i]
    && (fresh[i + 1] || fresh[i + 2] || split(word).some(part => STOP_WORDS.has(part))));
  return start < 0 ? '' : words.slice(start).join(' ');
}

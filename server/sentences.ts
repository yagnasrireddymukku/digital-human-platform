const SENTENCE_END = /[.!?।॥…]+["'”’)]*\s+|\n+/g;
const CLAUSE_END = /[,;:]\s+/g;
/** A long opening sentence is split at a clause so the voice starts sooner. */
const FIRST_CLAUSE_MIN = 40;

function lastBoundary(text: string, pattern: RegExp, from = 0): number {
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    const position = match.index + match[0].length;
    if (position >= from) end = position;
  }
  return end;
}

/** Splits streamed text into the part ready to be spoken and the remainder. */
export function takeSpeakable(buffer: string, isFirst: boolean): [ready: string, rest: string] {
  let end = lastBoundary(buffer, SENTENCE_END);
  if (!end && isFirst) end = lastBoundary(buffer, CLAUSE_END, FIRST_CLAUSE_MIN);
  return [buffer.slice(0, end), buffer.slice(end)];
}

/** Removes formatting marks that would otherwise be read aloud. */
export const plainSpeech = (text: string): string => text.replace(/[*_#`]/g, '');

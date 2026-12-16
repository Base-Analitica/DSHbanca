export type ExactExcerptResult =
  | { status: 'absent' | 'ambiguous' | 'invalid' }
  | { status: 'unique'; start: number; end: number; before: string; after: string };

export function selectExactExcerpt(text: string, anchor: string): ExactExcerptResult {
  if (anchor.length === 0 || /[\r\n]/u.test(anchor)) return { status: 'invalid' };

  const first = text.indexOf(anchor);
  if (first === -1) return { status: 'absent' };
  if (text.indexOf(anchor, first + 1) !== -1) return { status: 'ambiguous' };

  const end = first + anchor.length;
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const boundaries = new Set<number>([0, text.length]);
  for (const part of segmenter.segment(text)) {
    boundaries.add(part.index);
    boundaries.add(part.index + part.segment.length);
  }
  let start = first;
  let excerptEnd = end;
  while (!boundaries.has(start)) start--;
  while (!boundaries.has(excerptEnd)) excerptEnd++;

  return {
    status: 'unique', start: first, end,
    before: text.slice(0, start), after: text.slice(excerptEnd),
  };
}

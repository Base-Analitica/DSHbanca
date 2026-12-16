export type ExactExcerptResult =
  | { status: 'absent' | 'ambiguous' | 'invalid' }
  | { status: 'unique'; start: number; end: number; before: string; after: string };

export function selectExactExcerpt(text: string, anchor: string): ExactExcerptResult {
  if (typeof text !== 'string' || typeof anchor !== 'string' || anchor.length === 0 || /^\s+$/u.test(anchor)) {
    return { status: 'invalid' };
  }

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
  if (!boundaries.has(first) || !boundaries.has(end)) return { status: 'invalid' };

  return {
    status: 'unique', start: first, end,
    before: text.slice(0, first), after: text.slice(end),
  };
}

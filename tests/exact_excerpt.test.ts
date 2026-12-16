import { describe, expect, test } from 'bun:test';
import { selectExactExcerpt } from '../src/lib/exact_excerpt';

describe('selectExactExcerpt', () => {
  test('returns UTF-16 offsets and the complete surrounding excerpt for a unique literal', () => {
    expect(selectExactExcerpt('😀 início\r\nNão altere a nota. fim', 'Não altere')).toEqual({
      status: 'unique', start: 11, end: 21,
      before: '😀 início\r\n', after: ' a nota. fim',
    });
  });

  test('distinguishes absent, repeated including overlapping, and invalid anchors', () => {
    expect(selectExactExcerpt('abc', 'z')).toEqual({ status: 'absent' });
    expect(selectExactExcerpt('ababa', 'aba')).toEqual({ status: 'ambiguous' });
    expect(selectExactExcerpt('abc', '')).toEqual({ status: 'invalid' });
    expect(selectExactExcerpt('abc', '\n')).toEqual({ status: 'invalid' });
  });

  test('expands excerpt boundaries to grapheme boundaries', () => {
    const text = 'e\u0301 x';
    expect(selectExactExcerpt(text, 'x')).toEqual({
      status: 'unique', start: 3, end: 4, before: 'e\u0301 ', after: '',
    });
  });
});

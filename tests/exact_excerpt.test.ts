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

  test('returns context only at exact grapheme boundaries', () => {
    const text = 'e\u0301 x';
    expect(selectExactExcerpt(text, 'x')).toEqual({
      status: 'unique', start: 3, end: 4, before: 'e\u0301 ', after: '',
    });
  });
});

describe('grapheme-safe exact anchors', () => {
  test('rejects a literal anchor that splits a decomposed grapheme', () => {
    expect(selectExactExcerpt('e\u0301', 'e')).toEqual({ status: 'invalid' });
    expect(selectExactExcerpt('e\u0301', '\u0301')).toEqual({ status: 'invalid' });
  });

  test('rejects anchors that split a ZWJ emoji or surrogate pair', () => {
    expect(selectExactExcerpt('👩‍💻', '👩')).toEqual({ status: 'invalid' });
    expect(selectExactExcerpt('😀', '\ud83d')).toEqual({ status: 'invalid' });
  });

  test('keeps NFC and NFD distinct and matching case literal', () => {
    expect(selectExactExcerpt('é', 'e\u0301')).toEqual({ status: 'absent' });
    expect(selectExactExcerpt('Texto', 'texto')).toEqual({ status: 'absent' });
  });

  test('preserves negation outside the anchor when reconstructing the whole source', () => {
    const source = 'Não deve corrigir: nota mantida';
    const result = selectExactExcerpt(source, 'nota');
    expect(result).toEqual({
      status: 'unique', start: 19, end: 23,
      before: 'Não deve corrigir: ', after: ' mantida',
    });
    if (result.status === 'unique') {
      expect(result.before + source.slice(result.start, result.end) + result.after).toBe(source);
    }
  });

  test('rejects whitespace-only anchors and accepts complete CRLF literals', () => {
    expect(selectExactExcerpt('a  b', '  ')).toEqual({ status: 'invalid' });
    expect(selectExactExcerpt('a\r\nb', 'a\r\n')).toEqual({
      status: 'unique', start: 0, end: 3, before: '', after: 'b',
    });
    expect(selectExactExcerpt('a\r\nb', 'a\r')).toEqual({ status: 'invalid' });
  });

  test('returns invalid for non-string runtime inputs', () => {
    expect(selectExactExcerpt(null as unknown as string, 'a')).toEqual({ status: 'invalid' });
    expect(selectExactExcerpt('abc', 1 as unknown as string)).toEqual({ status: 'invalid' });
  });

  test('detects common repeated literals', () => {
    expect(selectExactExcerpt('go go', 'go')).toEqual({ status: 'ambiguous' });
  });
});

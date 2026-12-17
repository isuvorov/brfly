import { describe, expect, test } from 'bun:test';
import { corpusWer, editDistance, normalizeWords, numberToWords } from '../bench/wer.js';

describe('numberToWords', () => {
  test('spells numbers the way Golos references do', () => {
    expect(numberToWords(0)).toBe('ноль');
    expect(numberToWords(2)).toBe('два');
    expect(numberToWords(21)).toBe('двадцать один');
    expect(numberToWords(60000)).toBe('шестьдесят тысяч');
    expect(numberToWords(2024)).toBe('две тысячи двадцать четыре');
    expect(numberToWords(1001)).toBe('одна тысяча один');
    expect(numberToWords(5_300_000)).toBe('пять миллионов триста тысяч');
  });
});

describe('normalizeWords', () => {
  test('lowercase, ё → е, no punctuation, digits spelled out, hyphens split', () => {
    expect(normalizeWords('Ещё в 2 раза, во-первых!')).toEqual([
      'еще',
      'в',
      'два',
      'раза',
      'во',
      'первых',
    ]);
    expect(normalizeWords('60 000 тенге')).toEqual(['шестьдесят', 'тысяч', 'тенге']);
  });
});

describe('WER', () => {
  test('edit distance counts substitutions, insertions and deletions', () => {
    expect(editDistance(['a', 'b', 'c'], ['a', 'x', 'c', 'd'])).toBe(2);
    expect(editDistance([], ['a'])).toBe(1);
  });

  test('corpus WER weighs utterances by length', () => {
    const wer = corpusWer([
      { ref: 'раз два три', hyp: 'Раз, два, три.' },
      { ref: 'один', hyp: 'одна' },
    ]);
    expect(wer).toBeCloseTo(1 / 4);
  });
});

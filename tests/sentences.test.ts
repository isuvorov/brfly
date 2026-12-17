import { describe, expect, test } from 'bun:test';
import { padSamples, SampleBuffer } from '../src/stt/sampleBuffer.js';
import {
  carrySplitIndex,
  endsSentence,
  SentenceAssembler,
  sentenceStarts,
  shouldJoin,
  type TimedToken,
  tokensToSentences,
  toTimedTokens,
} from '../src/stt/sentences.js';

/** Tokens the way GigaAM gives them: a leading space starts a word, marks are separate */
function tokens(spec: string, start = 0, step = 0.2): TimedToken[] {
  return spec.split('|').map((text, i) => ({ text, time: start + i * step }));
}

const text = (t: TimedToken[]) =>
  t
    .map((x) => x.text)
    .join('')
    .trim();

const ASSEMBLER = { maxCarrySeconds: 8, maxSentenceSeconds: 30 };

describe('toTimedTokens', () => {
  test('shifts chunk timestamps to file time', () => {
    expect(toTimedTokens([' Да', '.'], [0.4, 0.9], 10)).toEqual([
      { text: ' Да', time: 10.4 },
      { text: '.', time: 10.9 },
    ]);
  });

  test('ignores tokens without a timestamp', () => {
    expect(toTimedTokens([' Да', '.'], [0.4], 0)).toHaveLength(1);
  });
});

describe('sentenceStarts / endsSentence', () => {
  test('splits after . ? ! and keeps closing quotes with the sentence', () => {
    const t = tokens(' Да|.| Ну|?| Он| сказал| «| нет|!|»| Всё');
    expect(sentenceStarts(t)).toEqual([0, 2, 4, 10]);
  });

  test('a trailing mark does not open an empty sentence', () => {
    expect(sentenceStarts(tokens(' Да|.'))).toEqual([0]);
    expect(sentenceStarts([])).toEqual([]);
  });

  test('endsSentence looks past closing quotes', () => {
    expect(endsSentence(tokens(' нет|!|»'))).toBe(true);
    expect(endsSentence(tokens(' нет|,'))).toBe(false);
    expect(endsSentence([])).toBe(false);
  });
});

describe('tokensToSentences', () => {
  test('one segment per sentence, timed by its tokens', () => {
    const t = [
      { text: ' За', time: 0.44 },
      { text: 'пу', time: 0.56 },
      { text: 'стил', time: 0.72 },
      { text: '.', time: 1.88 },
      { text: ' Так', time: 2.04 },
      { text: '-', time: 2.24 },
      { text: 'с', time: 2.3 },
      { text: '.', time: 2.5 },
    ];
    const segments = tokensToSentences(t, { start: 0, end: 3 });
    expect(segments.map((s) => s.text)).toEqual(['Запустил.', 'Так-с.']);
    // The end follows the last spoken token, not the late period token
    expect(segments[0].start).toBeCloseTo(0.44);
    expect(segments[0].end).toBeCloseTo(1.02);
    expect(segments[1].start).toBeCloseTo(2.04);
    expect(segments[1].end).toBeCloseTo(2.6);
  });

  test('never ends past the audio it came from', () => {
    const [segment] = tokensToSentences(tokens(' Да|.', 1), { start: 0, end: 1.1 });
    expect(segment.end).toBeCloseTo(1.1);
  });
});

describe('carrySplitIndex', () => {
  test('carries the last sentence', () => {
    const t = tokens(' Да|.| Ну| и| вот');
    expect(carrySplitIndex(t, 1, 8)).toBe(2);
  });

  test('a long last sentence carries only its last words', () => {
    // 50 words, 0.2 s apart: the sentence lasts 10 s, the carry stops at 3 s
    const t = tokens(Array.from({ length: 50 }, (_, i) => ` w${i}`).join('|'));
    const split = carrySplitIndex(t, 10, 3);
    expect(split).toBe(35);
    expect(10 - t[split].time).toBeLessThanOrEqual(3);
  });

  test('nothing to carry when no word starts within the limit', () => {
    const t = [{ text: ' дол', time: 0 }, ...tokens('го|го|го', 1)];
    expect(carrySplitIndex(t, 20, 3)).toBe(t.length);
  });
});

describe('shouldJoin', () => {
  test('always joins a piece the VAD cut at its length limit', () => {
    expect(shouldJoin(tokens(' Да|.'), 0.1)).toBe(true);
  });

  test('joins an unfinished sentence across a short pause only', () => {
    expect(shouldJoin(tokens(' к| нашему'), 1.2)).toBe(true);
    expect(shouldJoin(tokens(' к| нашему'), 4)).toBe(false);
    expect(shouldJoin(tokens(' Да|.'), 1.2)).toBe(false);
  });
});

describe('SentenceAssembler', () => {
  test('holds the last sentence back until the next piece', () => {
    const a = new SentenceAssembler(ASSEMBLER);
    const first = a.begin(0, 0);
    expect(first).toEqual({ from: 0, emit: [] });
    const out = a.push(tokens(' Раз|.| Два|.', 0.2), 0, 1.2, 1);
    expect(out.map((s) => s.text)).toEqual(['Раз.']);
    // A real pause after a finished sentence: it is printed, decoding starts fresh
    const second = a.begin(5, 4.5);
    expect(second.emit.map((s) => s.text)).toEqual(['Два.']);
    expect(second.from).toBe(4.5);
  });

  test('a phrase cut by the VAD is decoded again with the next piece', () => {
    const a = new SentenceAssembler(ASSEMBLER);
    a.begin(0, 0);
    // The cut at 20 s split "нашему стандартному" in two
    const head = [...tokens(' Раз|.', 0.2), ...tokens(' к| нашему| станда', 18)];
    expect(a.push(head, 0, 20.3, 20).map((s) => s.text)).toEqual(['Раз.']);
    const next = a.begin(20.05, 19.55);
    expect(next.emit).toEqual([]);
    // Decoding restarts a little before "к", the carried sentence
    expect(next.from).toBeGreaterThan(0.6);
    expect(next.from).toBeLessThanOrEqual(18);
    const redo = tokens(' к| нашему| стандартному| плану|.', 18);
    a.push(redo, next.from, 25, 24.7);
    expect(a.finish().map((s) => s.text)).toEqual(['к нашему стандартному плану.']);
  });

  test('a long sentence keeps its start and re-decodes only the end', () => {
    const a = new SentenceAssembler({ maxCarrySeconds: 3, maxSentenceSeconds: 30 });
    a.begin(0, 0);
    const words = tokens(Array.from({ length: 50 }, (_, i) => ` w${i}`).join('|'));
    a.push(words, 0, 10, 10);
    const next = a.begin(10.1, 9.6);
    expect(next.from).toBeGreaterThan(6.8);
    const redo = tokens(' w35| w36| w37| конец|.', next.from + 0.1);
    const out = [...a.push(redo, next.from, 12, 12), ...a.finish()];
    expect(out).toHaveLength(1);
    const [sentence] = out;
    expect(sentence.text.startsWith('w0 w1')).toBe(true);
    expect(sentence.text.endsWith('w34 w35 w36 w37 конец.')).toBe(true);
    expect(sentence.start).toBe(0);
  });

  test('a sentence with no end mark is printed once it grows too long', () => {
    const a = new SentenceAssembler({ maxCarrySeconds: 2, maxSentenceSeconds: 5 });
    a.begin(0, 0);
    const words = tokens(Array.from({ length: 40 }, (_, i) => ` w${i}`).join('|'));
    const out = a.push(words, 0, 8, 8);
    expect(out).toHaveLength(1);
    expect(out[0].text.startsWith('w0')).toBe(true);
    const rest = a.finish();
    expect(text(words)).toBe(`${out[0].text} ${rest[0].text}`);
  });

  test('padding never re-reads audio that was already decoded', () => {
    const a = new SentenceAssembler(ASSEMBLER);
    a.begin(0, 0);
    a.push(tokens(' Раз|.', 0.2), 0, 1.3, 1);
    expect(a.begin(1.7, 1.2).from).toBe(1.3);
  });
});

describe('SampleBuffer', () => {
  test('slices across chunks by absolute index and forgets old chunks', () => {
    const b = new SampleBuffer();
    b.append(Float32Array.from([0, 1, 2]));
    b.append(Float32Array.from([3, 4]));
    b.append(Float32Array.from([5, 6, 7]));
    expect(Array.from(b.slice(2, 6))).toEqual([2, 3, 4, 5]);
    b.dropBefore(4);
    expect(b.start).toBe(3);
    expect(b.end).toBe(8);
    // Clamped to what is held
    expect(Array.from(b.slice(0, 5))).toEqual([3, 4]);
    expect(Array.from(b.slice(7, 20))).toEqual([7]);
  });
});

describe('padSamples', () => {
  test('empty stays empty, short gets silence appended, long is untouched', () => {
    expect(padSamples(new Float32Array(0), 8)).toHaveLength(0);
    expect(Array.from(padSamples(Float32Array.from([1, 2]), 4))).toEqual([1, 2, 0, 0]);
    const long = new Float32Array(10);
    expect(padSamples(long, 4)).toBe(long);
  });
});

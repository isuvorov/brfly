import { describe, expect, test } from 'bun:test';
import { parseFlag, parseSpeakers } from '../src/commands/analysisArgs.js';
import { formatSrt, formatVtt, segmentsToText } from '../src/stt/format.js';
import { mergeSoundEvents } from '../src/stt/soundEvents.js';
import { clusterVoices, labelSegments, nameSpeakers } from '../src/stt/speakers.js';
import { addVoice, loadVoices, removeVoice, saveVoices } from '../src/stt/voices.js';
import type { SoundEvent, SpeechSegment } from '../src/types.js';

/** A voice = a direction in 8-d space plus a little per-sentence wobble */
function voice(axis: number, wobble = 0): number[] {
  const v = Array.from({ length: 8 }, (_, i) => (i === axis ? 1 : 0.05));
  v[(axis + 1) % 8] += wobble;
  return v;
}

describe('clusterVoices', () => {
  test('two main voices, a quiet third person, and a stray "угу" folded into a main voice', () => {
    const samples = [
      { vector: voice(0, 0.1), seconds: 5 },
      { vector: voice(1, 0.1), seconds: 6 },
      { vector: voice(0, -0.1), seconds: 7 },
      { vector: voice(1, 0.2), seconds: 4 },
      // the third person: two short replies, unlike anyone else
      { vector: voice(2), seconds: 2 },
      { vector: voice(2, 0.1), seconds: 2 },
      // one odd sentence, closest to voice 0
      { vector: voice(0, 0.9), seconds: 2 },
      // too short to fingerprint
      { vector: null, seconds: 0.3 },
    ];
    const result = clusterVoices(samples);
    expect(result.centroids).toHaveLength(3);
    // numbered by first appearance
    expect(result.labels).toEqual([0, 1, 0, 1, 2, 2, 0, -1]);
    expect(result.seconds).toEqual([14, 10, 4]);
  });

  test('a fixed number of speakers', () => {
    const samples = [0, 1, 2, 3].map((axis) => ({ vector: voice(axis), seconds: 5 }));
    expect(clusterVoices(samples, { speakers: 2 }).centroids).toHaveLength(2);
    expect(clusterVoices(samples, { speakers: 4 }).centroids).toHaveLength(4);
  });

  test('nothing to fingerprint', () => {
    expect(clusterVoices([{ vector: null, seconds: 1 }])).toEqual({
      labels: [-1],
      centroids: [],
      seconds: [],
    });
  });
});

describe('nameSpeakers', () => {
  test('each name once, best match first, nothing below the threshold', () => {
    const centroids = [voice(0), voice(1), voice(2)].map((v) => {
      const n = Math.hypot(...v);
      return v.map((x) => x / n);
    });
    const names = nameSpeakers(centroids, [
      { name: 'Игорь', vector: voice(0, 0.05) },
      { name: 'Аня', vector: voice(1) },
      { name: 'Никто', vector: voice(5) },
    ]);
    expect(names.map((n) => n?.name)).toEqual(['Игорь', 'Аня', undefined]);
    expect(names[0]?.similarity).toBeGreaterThan(0.9);
  });
});

const SEGMENTS: SpeechSegment[] = [
  { start: 0, end: 2, text: 'Привет.' },
  { start: 2.5, end: 4, text: 'Привет!' },
  { start: 4.2, end: 4.4, text: 'Угу.' },
  { start: 5, end: 7, text: 'Как дела?' },
];

describe('labelSegments', () => {
  test('labels turns, a sentence without a fingerprint takes its neighbour', () => {
    const { segments, speakers } = labelSegments(
      SEGMENTS,
      { labels: [0, 1, -1, 0], centroids: [[1], [0]], seconds: [4, 1.5] },
      [{ name: 'Игорь', similarity: 0.8 }, undefined],
    );
    expect(segments.map((s) => s.speaker)).toEqual(['Игорь', 'S2', 'S2', 'Игорь']);
    expect(speakers).toEqual([
      { label: 'Игорь', seconds: 4, name: 'Игорь', similarity: 0.8 },
      { label: 'S2', seconds: 1.5 },
    ]);
  });

  test('one unnamed voice: no labels at all', () => {
    const { segments } = labelSegments(SEGMENTS, {
      labels: [0, 0, -1, 0],
      centroids: [[1]],
      seconds: [6],
    });
    expect(segments.every((s) => s.speaker === undefined)).toBe(true);
  });
});

describe('mergeSoundEvents', () => {
  const w = (start: number, tags: Array<[string, number]>) => ({
    start,
    end: start + 5,
    tags: tags.map(([name, prob]) => ({ name, prob })),
  });

  test('merges overlapping windows, keeps only listed classes above their score', () => {
    const events = mergeSoundEvents([
      w(0, [['Speech', 0.9]]),
      w(2.5, [['Music', 0.7]]),
      w(5, [
        ['Music', 0.8],
        ['Laughter', 0.3],
      ]),
      w(7.5, [
        ['Speech', 0.9],
        ['Laughter', 0.6],
      ]),
      w(10, [['Clicking', 0.9]]),
    ]);
    expect(events).toEqual([
      { start: 2.5, end: 10, label: 'music', source: 'Music', score: 0.8 },
      { start: 7.5, end: 12.5, label: 'laughter', source: 'Laughter', score: 0.6 },
    ]);
  });

  test('singing is not also music; short traffic is dropped', () => {
    const events = mergeSoundEvents([
      w(0, [
        ['Music', 0.8],
        ['Singing', 0.35],
      ]),
      w(2.5, [
        ['Music', 0.8],
        ['Singing', 0.6],
      ]),
      w(20, [['Traffic noise, roadway noise', 0.9]]),
    ]);
    expect(events.map((e) => e.label)).toEqual(['singing']);
  });
});

describe('transcript with speakers and events', () => {
  const segments: SpeechSegment[] = [
    { start: 8, end: 9, text: 'Привет.', speaker: 'S1' },
    { start: 9.2, end: 10, text: 'Как дела?', speaker: 'S1' },
    { start: 11, end: 12, text: 'Норм.', speaker: 'Игорь' },
  ];
  const events: SoundEvent[] = [
    { start: 0, end: 7.5, label: 'music', source: 'Music', score: 0.8 },
  ];

  test('text: turns as paragraphs, events where they happen', () => {
    expect(segmentsToText(segments, events)).toBe(
      '[music 0:00–0:08]\n\nS1: Привет. Как дела?\n\nИгорь: Норм.',
    );
    expect(segmentsToText([{ start: 0, end: 1, text: 'Один голос.' }])).toBe('Один голос.');
  });

  test('srt and vtt', () => {
    expect(formatSrt(segments, events)).toStartWith(
      '1\n00:00:00,000 --> 00:00:07,500\n[music]\n\n2\n00:00:08,000 --> 00:00:09,000\nS1: Привет.\n\n',
    );
    expect(formatVtt(segments)).toContain('00:00:11.000 --> 00:00:12.000\n<v Игорь>Норм.\n');
  });
});

describe('speakers / events arguments', () => {
  test('parseSpeakers', () => {
    expect(parseSpeakers('auto')).toBe(true);
    expect(parseSpeakers('3')).toBe(3);
    expect(parseSpeakers('off')).toBe(false);
    expect(parseSpeakers(false)).toBe(false);
    expect(parseSpeakers(undefined, true)).toBe(true);
    expect(() => parseSpeakers('many')).toThrow('speakers must be');
    expect(() => parseSpeakers('1')).not.toThrow();
    expect(() => parseSpeakers('50')).toThrow();
  });

  test('parseFlag', () => {
    expect(parseFlag('true')).toBe(true);
    expect(parseFlag('0')).toBe(false);
    expect(parseFlag(undefined, true)).toBe(true);
    expect(() => parseFlag('maybe')).toThrow();
  });
});

describe('voice library', () => {
  test('add averages by seconds, rm removes, the file round-trips', async () => {
    let library = { model: 'speaker:campplus', voices: [] };
    library = addVoice(library, 'Игорь', [1, 0], 10, new Date('2026-01-01'));
    library = addVoice(library, 'Игорь', [0, 1], 10, new Date('2026-01-02'));
    library = addVoice(library, 'Аня', [0, 1], 5);
    const igor = library.voices.find((v) => v.name === 'Игорь');
    expect(igor?.seconds).toBe(20);
    expect(igor?.vector[0]).toBeCloseTo(Math.SQRT1_2);
    expect(library.voices.map((v) => v.name)).toEqual(['Аня', 'Игорь']);
    expect(removeVoice(library, 'Аня').voices).toHaveLength(1);
    expect(() => removeVoice(library, 'Нет')).toThrow('No voice named');

    const file = `/tmp/brfly-voices-test-${process.pid}.json`;
    await saveVoices(library, file);
    expect(await loadVoices(file)).toEqual(library);
    expect((await loadVoices('/tmp/brfly-no-such-voices.json')).voices).toEqual([]);
    await saveVoices({ ...library, model: 'speaker:other' }, file);
    await expect(loadVoices(file)).rejects.toThrow('add the voices again');
  });
});

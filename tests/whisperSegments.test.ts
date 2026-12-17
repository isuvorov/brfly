import { describe, expect, test } from 'bun:test';
import { parseSrtSegments, whisperCliArgs } from '../src/stt/whisperSegments.js';

describe('parseSrtSegments', () => {
  test('reads times and joins multi-line cues', () => {
    const srt =
      '1\n00:00:01,500 --> 00:00:03,000\nПривет\nмир\n\n2\n01:00:00,000 --> 01:00:02,250\nПока\n\n';
    expect(parseSrtSegments(srt)).toEqual([
      { start: 1.5, end: 3, text: 'Привет мир' },
      { start: 3600, end: 3602.25, text: 'Пока' },
    ]);
  });

  test('skips empty cues and garbage', () => {
    expect(parseSrtSegments('1\n00:00:00,000 --> 00:00:01,000\n\n\nnot srt')).toEqual([]);
  });
});

describe('whisperCliArgs', () => {
  test('adds VAD, CPU and one --file per input', () => {
    const args = whisperCliArgs(
      { modelPath: 'm.bin', language: 'ru', threads: 4, vadModelPath: 'vad.bin', gpu: false },
      ['a.wav', 'b.wav'],
    );
    expect(args).toContain('--no-gpu');
    expect(args.join(' ')).toContain('--vad --vad-model vad.bin');
    expect(args.join(' ')).toContain('--file a.wav --file b.wav');
  });

  test('no VAD and GPU by default; explicit output base', () => {
    const args = whisperCliArgs(
      { modelPath: 'm.bin', language: 'auto', threads: 1 },
      ['a.wav'],
      'out',
    );
    expect(args).not.toContain('--vad');
    expect(args).not.toContain('--no-gpu');
    expect(args.join(' ')).toContain('--output-srt --output-file out');
  });
});

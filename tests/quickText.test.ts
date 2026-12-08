import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { execa } from 'execa';
import {
  formatSrtBlock,
  formatSrtTime,
  isQuickTextCommand,
  parseQuickTextArgs,
  phraseSeparator,
} from '../src/commands/quickText.js';
import {
  PARAGRAPH_PAUSE_SECONDS,
  SENTENCE_PARAGRAPH_PAUSE_SECONDS,
  SPEECH_MODELS_DIR,
} from '../src/config.js';
import { getGigaamModelPaths, resolveModelName } from '../src/models/registry.js';
import { bytesToSamples } from '../src/stt/gigaam.js';

const CLI = join(import.meta.dir, '..', 'src', 'cli.ts');
const GIGAAM_PATHS = getGigaamModelPaths(SPEECH_MODELS_DIR);
// GigaAM's example.wav (Pushkin) twice, separated by 3 s of silence
const SPEECH = join(import.meta.dir, 'fixtures', 'speech-ru.ogg');
const HAS_GIGAAM = existsSync(GIGAAM_PATHS.encoder) && existsSync(GIGAAM_PATHS.vad);
const HAS_GIGAAM_V2 =
  HAS_GIGAAM &&
  existsSync(getGigaamModelPaths(SPEECH_MODELS_DIR, resolveModelName('gigaam:v2')).encoder);

describe('isQuickTextCommand', () => {
  test('detects t and text subcommands', () => {
    expect(isQuickTextCommand(['t', 'voice.ogg'])).toBe(true);
    expect(isQuickTextCommand(['text', 'voice.ogg'])).toBe(true);
  });

  test('keeps batch mode for paths and empty args', () => {
    expect(isQuickTextCommand(['/path/to/media'])).toBe(false);
    expect(isQuickTextCommand(['tests'])).toBe(false);
    expect(isQuickTextCommand([])).toBe(false);
  });
});

describe('parseQuickTextArgs', () => {
  test('defaults to gigaam plain text', () => {
    const opts = parseQuickTextArgs(['t', 'a.ogg', 'b.m4a']);
    expect(opts.files).toEqual(['a.ogg', 'b.m4a']);
    expect(opts.model).toBe('gigaam');
    expect(opts.srt).toBe(false);
    expect(opts.threads).toBeGreaterThan(0);
  });

  test('parses model, srt and whisper options', () => {
    const opts = parseQuickTextArgs([
      'text',
      'a.ogg',
      '--srt',
      '-m',
      'whisper:small',
      '-l',
      'en',
      '-t',
      '4',
    ]);
    expect(opts.model).toBe('whisper:small');
    expect(opts.srt).toBe(true);
    expect(opts.language).toBe('en');
    expect(opts.threads).toBe(4);
  });
});

describe('formatSrt', () => {
  test('formats timestamps', () => {
    expect(formatSrtTime(0)).toBe('00:00:00,000');
    expect(formatSrtTime(9.254)).toBe('00:00:09,254');
    expect(formatSrtTime(3725.5)).toBe('01:02:05,500');
  });

  test('formats a block', () => {
    expect(formatSrtBlock(2, { start: 1.5, end: 3, text: 'привет' })).toBe(
      '2\n00:00:01,500 --> 00:00:03,000\nпривет\n\n',
    );
  });
});

describe('bytesToSamples', () => {
  test('splits float32 bytes and keeps the remainder', () => {
    const source = new Float32Array([0.5, -0.25]);
    const bytes = new Uint8Array(source.buffer);
    const withTail = new Uint8Array([...bytes, 1, 2, 3]);
    const { samples, rest } = bytesToSamples(withTail);
    expect(Array.from(samples)).toEqual([0.5, -0.25]);
    expect(Array.from(rest)).toEqual([1, 2, 3]);
  });
});

describe('phraseSeparator', () => {
  const at = (start: number, end: number, text = 'и дальше') => ({ start, end, text });

  test('prints nothing before the first phrase', () => {
    expect(phraseSeparator(undefined, at(0, 1))).toBe('');
  });

  test('keeps a sentence split by the phrase-length limit together', () => {
    expect(phraseSeparator(at(0, 20, 'Конец фразы.'), at(20.07, 25))).toBe(' ');
  });

  test('joins an unfinished sentence even after a pause', () => {
    expect(phraseSeparator(at(0, 5, 'и потом'), at(5 + SENTENCE_PARAGRAPH_PAUSE_SECONDS, 9))).toBe(
      ' ',
    );
  });

  test('starts a new paragraph after a finished sentence and a pause', () => {
    for (const end of ['Готово.', 'Правда?', 'Ура!', 'Ну…', 'Он сказал: «да.»']) {
      expect(phraseSeparator(at(0, 5, end), at(5 + SENTENCE_PARAGRAPH_PAUSE_SECONDS, 9))).toBe(
        '\n\n',
      );
    }
  });

  test('always starts a new paragraph after a long pause', () => {
    expect(phraseSeparator(at(0, 5, 'и потом'), at(5 + PARAGRAPH_PAUSE_SECONDS, 9))).toBe('\n\n');
  });
});

describe.skipIf(!HAS_GIGAAM)('brfly t (GigaAM)', () => {
  test('transcribes to plain text with punctuation and paragraphs', async () => {
    const { stdout } = await execa('bun', ['run', CLI, 't', SPEECH]);
    expect(stdout).toContain('У лукоморья дуб зелёный');
    expect(stdout).toContain('похвал,');
    expect(stdout.split('\n\n').length).toBe(2);
  }, 120000);

  test('outputs SRT with --srt', async () => {
    const { stdout } = await execa('bun', ['run', CLI, 't', SPEECH, '--srt']);
    expect(stdout).toMatch(/^1\n\d{2}:\d{2}:\d{2},\d{3} --> \d{2}:\d{2}:\d{2},\d{3}\n/);
  }, 120000);

  // Only when v2 is already pulled: tests never download models
  test.skipIf(!HAS_GIGAAM_V2)(
    'uses an older GigaAM with -m',
    async () => {
      const { stdout } = await execa('bun', ['run', CLI, 't', SPEECH, '-m', 'gigaam:v2']);
      expect(stdout).toContain('лукоморья дуб зеленый');
    },
    120000,
  );

  test('rejects unknown models before transcribing', async () => {
    const result = await execa('bun', ['run', CLI, 't', SPEECH, '-m', 'gigaam:v9'], {
      reject: false,
    });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Unknown model');
  });

  test('fails with a message on stderr for missing files', async () => {
    const result = await execa('bun', ['run', CLI, 't', 'missing.ogg'], { reject: false });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('File not found');
  });
});

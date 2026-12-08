import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { access, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { convertToMp3 } from '../src/media/convertToMp3.js';
import { deduplicateSrt, parseSrtToText, transcribeWithWhisper } from '../src/stt/transcribe.js';
import {
  HAS_WHISPER,
  TEST_MODEL_PATH,
  TEST_MOV_FILE,
  TEST_MOV_NAME,
  TESTS_DIR,
} from './helpers.js';

const MP3_FILE = join(TESTS_DIR, `${TEST_MOV_NAME}.mp3`);
const TXT_FILE = join(TESTS_DIR, `${TEST_MOV_NAME}.tiny.txt`);
const SRT_FILE = join(TESTS_DIR, `${TEST_MOV_NAME}.tiny.srt`);

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function cleanup() {
  for (const f of [MP3_FILE, TXT_FILE, SRT_FILE]) {
    if (await fileExists(f)) await unlink(f);
  }
}

describe('parseSrtToText', () => {
  test('extracts text from SRT content', () => {
    const srt = `1
00:00:00,000 --> 00:00:05,000
Hello world

2
00:00:05,000 --> 00:00:10,000
Second line
`;
    expect(parseSrtToText(srt)).toBe('Hello world\nSecond line\n');
  });

  test('deduplicates consecutive identical text', () => {
    const srt = `1
00:00:00,000 --> 00:00:02,000
Hello world

2
00:00:02,000 --> 00:00:04,000
Hello world

3
00:00:04,000 --> 00:00:06,000
Something new

4
00:00:06,000 --> 00:00:08,000
Something new

5
00:00:08,000 --> 00:00:10,000
Hello world
`;
    expect(parseSrtToText(srt)).toBe('Hello world\nSomething new\nHello world\n');
  });

  test('returns empty string for empty input', () => {
    expect(parseSrtToText('')).toBe('');
  });

  test('handles SRT with only whitespace lines', () => {
    expect(parseSrtToText('\n\n\n')).toBe('');
  });
});

describe('deduplicateSrt', () => {
  test('removes consecutive duplicate blocks', () => {
    const srt = `1
00:00:00,000 --> 00:00:02,000
Hello

2
00:00:02,000 --> 00:00:04,000
Hello

3
00:00:04,000 --> 00:00:06,000
World
`;
    const result = deduplicateSrt(srt);
    expect(result).toBe(`1
00:00:00,000 --> 00:00:02,000
Hello

2
00:00:04,000 --> 00:00:06,000
World
`);
  });

  test('keeps non-consecutive duplicates', () => {
    const srt = `1
00:00:00,000 --> 00:00:02,000
Hello

2
00:00:02,000 --> 00:00:04,000
World

3
00:00:04,000 --> 00:00:06,000
Hello
`;
    const result = deduplicateSrt(srt);
    expect(result).toContain('Hello');
    expect(result).toContain('World');
    // Should have 3 blocks (no consecutive dupes)
    expect(result.split('\n\n').length).toBe(3);
  });

  test('returns empty string for empty input', () => {
    expect(deduplicateSrt('')).toBe('');
  });
});

describe.skipIf(!HAS_WHISPER)('transcribe', () => {
  beforeAll(async () => {
    await cleanup();
    await convertToMp3(TEST_MOV_FILE, MP3_FILE);
  });

  afterAll(async () => {
    await cleanup();
  });

  test('transcribeWithWhisper produces .txt and .srt files', async () => {
    const result = await transcribeWithWhisper(
      MP3_FILE,
      TESTS_DIR,
      TEST_MODEL_PATH,
      TEST_MOV_NAME,
      'ru',
      'tiny',
    );
    expect(result.mp3File).toBe(MP3_FILE);
    expect(result.txtFile).toBe(TXT_FILE);
    expect(result.srtFile).toBe(SRT_FILE);
    expect(result.elapsed).toBeGreaterThanOrEqual(0);
    expect(await fileExists(TXT_FILE)).toBe(true);
    expect(await fileExists(SRT_FILE)).toBe(true);
  }, 120_000);
});

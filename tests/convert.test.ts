import { afterAll, describe, expect, test } from 'bun:test';
import { access, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { convertToMp3 } from '../src/media/convertToMp3.js';
import { HAS_FFMPEG, TEST_MOV_FILE, TEST_MOV_NAME, TESTS_DIR } from './helpers.js';

const OUTPUT_MP3 = join(TESTS_DIR, `${TEST_MOV_NAME}.mp3`);

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

afterAll(async () => {
  if (await fileExists(OUTPUT_MP3)) {
    await unlink(OUTPUT_MP3);
  }
});

describe.skipIf(!HAS_FFMPEG)('convert', () => {
  test('convertToMp3 converts .mov to .mp3', async () => {
    // Clean up before test
    if (await fileExists(OUTPUT_MP3)) {
      await unlink(OUTPUT_MP3);
    }

    const result = await convertToMp3(TEST_MOV_FILE, OUTPUT_MP3);
    expect(result.inputFile).toBe(TEST_MOV_FILE);
    expect(result.outputFile).toBe(OUTPUT_MP3);
    expect(result.elapsed).toBeGreaterThanOrEqual(0);
    expect(await fileExists(OUTPUT_MP3)).toBe(true);
  }, 30_000);
});

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import {
  HAS_WHISPER,
  TEST_ASSETS_DIR,
  TEST_MODEL_PATH,
  TEST_MOV_NAME,
  TESTS_DIR,
} from './helpers.js';

const INDEX_PATH = join(TESTS_DIR, '..', 'src', 'cli.ts');
// Outputs (mp3, txt, srt, frames) go to a temp dir, so tests/ stays clean
let outDir = '';
const MP3_FILE = () => join(outDir, `${TEST_MOV_NAME}.mp3`);
const TXT_FILE = () => join(outDir, `${TEST_MOV_NAME}.tiny.txt`);
const SRT_FILE = () => join(outDir, `${TEST_MOV_NAME}.tiny.srt`);

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!HAS_WHISPER)('integration', () => {
  beforeAll(async () => {
    outDir = await mkdtemp(join(tmpdir(), 'brfly-integration-'));
  });

  afterAll(async () => {
    await rm(outDir, { recursive: true, force: true });
  });

  test('full pipeline: MOV → MP3 → TXT via CLI', async () => {
    await execa(
      'bun',
      [
        'run',
        INDEX_PATH,
        TEST_ASSETS_DIR,
        '--output-dir',
        outDir,
        '-m',
        'tiny',
        '--model-path',
        TEST_MODEL_PATH,
        '--no-brief',
      ],
      { timeout: 120_000 },
    );

    expect(await fileExists(MP3_FILE())).toBe(true);
    expect(await fileExists(TXT_FILE())).toBe(true);
    expect(await fileExists(SRT_FILE())).toBe(true);
  }, 120_000);

  test('skips already processed files on re-run', async () => {
    // Files should already exist from previous test
    expect(await fileExists(MP3_FILE())).toBe(true);
    expect(await fileExists(TXT_FILE())).toBe(true);

    await execa(
      'bun',
      [
        'run',
        INDEX_PATH,
        TEST_ASSETS_DIR,
        '--output-dir',
        outDir,
        '-m',
        'tiny',
        '--model-path',
        TEST_MODEL_PATH,
        '--no-brief',
      ],
      { timeout: 30_000 },
    );

    // Should complete quickly without re-processing
    expect(await fileExists(TXT_FILE())).toBe(true);
  }, 30_000);
});

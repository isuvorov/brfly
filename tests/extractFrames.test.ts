import { afterAll, describe, expect, test } from 'bun:test';
import { access, unlink } from 'node:fs/promises';
import {
  calculateSpriteFrameCount,
  calculateSpriteGrid,
  extractFrames,
  getVideoDuration,
  SPRITE_MAX_FRAMES,
  SPRITE_MIN_FRAMES,
} from '../src/media/extractFrames.js';
import { HAS_FFMPEG, TEST_MOV_FILE, TEST_MOV_NAME, TESTS_DIR } from './helpers.js';

const TEST_NAME = TEST_MOV_NAME;

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

// Collect created frame files for cleanup
const createdFiles: string[] = [];

afterAll(async () => {
  for (const f of createdFiles) {
    if (await fileExists(f)) {
      await unlink(f);
    }
  }
});

describe.skipIf(!HAS_FFMPEG)('extractFrames', () => {
  test('getVideoDuration returns a positive number', async () => {
    const duration = await getVideoDuration(TEST_MOV_FILE);
    expect(duration).toBeGreaterThan(0);
  }, 10_000);

  test('extractFrames creates PNG files with correct naming', async () => {
    const result = await extractFrames(TEST_MOV_FILE, TESTS_DIR, TEST_NAME);
    createdFiles.push(...result.frameFiles);

    expect(result.inputFile).toBe(TEST_MOV_FILE);
    expect(result.frameFiles.length).toBe(5);
    expect(result.elapsed).toBeGreaterThanOrEqual(0);

    for (const f of result.frameFiles) {
      expect(await fileExists(f)).toBe(true);
      expect(f).toEndWith('.png');
    }
  }, 30_000);

  test('frame filenames match expected pattern', async () => {
    const result = await extractFrames(TEST_MOV_FILE, TESTS_DIR, TEST_NAME);
    // Files already exist from previous test, so this tests skip logic too

    const pattern = /^.+_\d{2}m\d{2}s\.png$/;
    for (const f of result.frameFiles) {
      const filename = f.split('/').pop()!;
      expect(filename).toMatch(pattern);
    }
  }, 30_000);

  test('extractFrames produces sprite sheet', async () => {
    const result = await extractFrames(TEST_MOV_FILE, TESTS_DIR, TEST_NAME);
    if (result.spriteSheet) {
      createdFiles.push(result.spriteSheet.filePath);
    }

    expect(result.spriteSheet).not.toBeNull();
    expect(result.spriteSheet!.filePath).toEndWith('_sprites.jpg');
    expect(await fileExists(result.spriteSheet!.filePath)).toBe(true);
    expect(result.spriteSheet!.frameCount).toBeGreaterThanOrEqual(SPRITE_MIN_FRAMES);
    expect(result.spriteSheet!.thumbWidth).toBe(160);
    expect(result.spriteSheet!.thumbHeight).toBe(90);
    expect(result.spriteSheet!.cols).toBeGreaterThan(0);
    expect(result.spriteSheet!.rows).toBeGreaterThan(0);
    expect(result.spriteSheet!.cols * result.spriteSheet!.rows).toBeGreaterThanOrEqual(
      result.spriteSheet!.frameCount,
    );
  }, 60_000);
});

describe('calculateSpriteFrameCount', () => {
  test('returns minimum for short durations', () => {
    expect(calculateSpriteFrameCount(10)).toBe(SPRITE_MIN_FRAMES);
    expect(calculateSpriteFrameCount(100)).toBe(SPRITE_MIN_FRAMES);
  });

  test('scales with duration', () => {
    // 600s / 2.5 = 240 frames
    expect(calculateSpriteFrameCount(600)).toBe(240);
  });

  test('caps at maximum', () => {
    expect(calculateSpriteFrameCount(10000)).toBe(SPRITE_MAX_FRAMES);
  });

  test('uses ceiling for non-integer counts', () => {
    // 251s / 2.5 = 100.4 → ceil = 101
    expect(calculateSpriteFrameCount(251)).toBe(101);
  });
});

describe('calculateSpriteGrid', () => {
  test('returns square-ish grid for 100 frames', () => {
    const grid = calculateSpriteGrid(100);
    expect(grid.cols).toBe(10);
    expect(grid.rows).toBe(10);
    expect(grid.cols * grid.rows).toBeGreaterThanOrEqual(100);
  });

  test('covers all frames', () => {
    const grid = calculateSpriteGrid(150);
    expect(grid.cols * grid.rows).toBeGreaterThanOrEqual(150);
  });

  test('handles perfect square', () => {
    const grid = calculateSpriteGrid(144);
    expect(grid.cols).toBe(12);
    expect(grid.rows).toBe(12);
  });

  test('handles non-square counts', () => {
    const grid = calculateSpriteGrid(101);
    expect(grid.cols * grid.rows).toBeGreaterThanOrEqual(101);
    // sqrt(101) ≈ 10.05, ceil = 11, rows = ceil(101/11) = 10
    expect(grid.cols).toBe(11);
    expect(grid.rows).toBe(10);
  });
});

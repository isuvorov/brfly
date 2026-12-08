import { access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { execa } from 'execa';
import type { ExtractFramesResult, ProgressCallback, SpriteSheetInfo } from '../types.js';
import { formatPathForLog } from '../utils/files.js';
import { log } from '../utils/log.js';
import { elapsedSeconds } from '../utils/timing.js';

export const FRAME_PERCENTAGES = [0, 25, 50, 75, 99];

export const SPRITE_THUMB_WIDTH = 160;
export const SPRITE_THUMB_HEIGHT = 90;
export const SPRITE_MIN_FRAMES = 100;
export const SPRITE_MAX_FRAMES = 500;
export const SPRITE_INTERVAL = 2.5;

export function calculateSpriteFrameCount(duration: number): number {
  return Math.min(
    SPRITE_MAX_FRAMES,
    Math.max(SPRITE_MIN_FRAMES, Math.ceil(duration / SPRITE_INTERVAL)),
  );
}

export function calculateSpriteGrid(count: number): { cols: number; rows: number } {
  const cols = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);
  return { cols, rows };
}

export async function generateSpriteSheet(
  inputFile: string,
  outputDir: string,
  name: string,
  duration: number,
  progress?: ProgressCallback,
): Promise<SpriteSheetInfo | null> {
  const frameCount = calculateSpriteFrameCount(duration);
  const { cols, rows } = calculateSpriteGrid(frameCount);
  const fps = frameCount / duration;
  const outputFile = join(outputDir, `${name}_sprites.jpg`);

  if (await fileExists(outputFile)) {
    if (progress) {
      progress.updateOutput('Sprite sheet exists, skipped');
    } else {
      log.debug(`  => Sprite sheet exists, skipped`);
    }
    return {
      filePath: outputFile,
      frameCount,
      thumbWidth: SPRITE_THUMB_WIDTH,
      thumbHeight: SPRITE_THUMB_HEIGHT,
      cols,
      rows,
      duration,
    };
  }

  if (progress) {
    progress.updateOutput(`Generating sprite sheet (${frameCount} frames)...`);
  } else {
    log.debug(`  => Generating sprite sheet (${frameCount} frames, ${cols}x${rows})`);
  }

  await execa('ffmpeg', [
    '-y',
    '-i',
    inputFile,
    '-vf',
    `fps=${fps},scale=${SPRITE_THUMB_WIDTH}:${SPRITE_THUMB_HEIGHT},tile=${cols}x${rows}`,
    '-frames:v',
    '1',
    '-q:v',
    '5',
    outputFile,
  ]);

  return {
    filePath: outputFile,
    frameCount,
    thumbWidth: SPRITE_THUMB_WIDTH,
    thumbHeight: SPRITE_THUMB_HEIGHT,
    cols,
    rows,
    duration,
  };
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export function formatTimestamp(seconds: number): string {
  const totalSeconds = Math.floor(seconds);
  const mm = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
  const ss = String(totalSeconds % 60).padStart(2, '0');
  return `${mm}m${ss}s`;
}

export async function getVideoDuration(inputFile: string): Promise<number> {
  const { stdout } = await execa('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    inputFile,
  ]);
  return parseFloat(stdout.trim());
}

export async function extractFrames(
  inputFile: string,
  outputDir: string,
  name: string,
  progress?: ProgressCallback,
): Promise<ExtractFramesResult> {
  const baseDir = dirname(inputFile);
  const inputName = formatPathForLog(inputFile, baseDir);
  if (progress) {
    progress.updateOutput(`Extracting: ${inputName}`);
  } else {
    log.debug(`Extracting frames: ${inputName}`);
  }

  const startMs = Date.now();
  const duration = await getVideoDuration(inputFile);
  const frameFiles: string[] = [];

  for (const pct of FRAME_PERCENTAGES) {
    const seconds = (duration * pct) / 100;
    const timestamp = formatTimestamp(seconds);
    const outputFile = join(outputDir, `${name}_${timestamp}.png`);

    if (await fileExists(outputFile)) {
      if (progress) {
        progress.updateOutput(`Frame ${pct}% exists, skipped`);
      } else {
        log.debug(`  => Frame ${pct}% exists, skipped: ${formatPathForLog(outputFile, outputDir)}`);
      }
      frameFiles.push(outputFile);
      continue;
    }

    await execa('ffmpeg', [
      '-y',
      '-ss',
      String(seconds),
      '-i',
      inputFile,
      '-vframes',
      '1',
      '-q:v',
      '2',
      outputFile,
    ]);

    frameFiles.push(outputFile);
    if (progress) {
      progress.updateOutput(`Frame ${pct}% (${timestamp})`);
    } else {
      log.debug(`  => Frame ${pct}% (${timestamp}): ${formatPathForLog(outputFile, outputDir)}`);
    }
  }

  // Generate sprite sheet (non-fatal)
  let spriteSheet: SpriteSheetInfo | null = null;
  try {
    spriteSheet = await generateSpriteSheet(inputFile, outputDir, name, duration, progress);
  } catch (err: any) {
    if (progress) {
      progress.updateOutput(`Sprite sheet failed: ${err.message || err}`);
    } else {
      log.debug(`  => Sprite sheet failed: ${err.message || err}`);
    }
  }

  const elapsed = elapsedSeconds(startMs);
  if (!progress) {
    log.debug(`  => Frames done (${elapsed}s)`);
  }

  return { inputFile, frameFiles, spriteSheet, elapsed };
}

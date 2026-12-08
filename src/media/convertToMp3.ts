import { dirname } from 'node:path';
import { execa } from 'execa';
import type { ConvertResult, ProgressCallback } from '../types.js';
import { formatPathForLog } from '../utils/files.js';
import { log } from '../utils/log.js';
import { elapsedSeconds } from '../utils/timing.js';

export async function convertToMp3(
  inputFile: string,
  outputFile: string,
  progress?: ProgressCallback,
): Promise<ConvertResult> {
  const baseDir = dirname(inputFile);
  const inputName = formatPathForLog(inputFile, baseDir);
  const outputName = formatPathForLog(outputFile, baseDir);
  if (progress) {
    progress.updateOutput(`${inputName} => ${outputName}`);
  } else {
    log.debug(`Converting: ${inputName} => ${outputName}`);
  }

  const startMs = Date.now();

  await execa('ffmpeg', [
    '-y',
    '-i',
    inputFile,
    '-vn',
    '-acodec',
    'libmp3lame',
    '-q:a',
    '0',
    outputFile,
  ]);

  const elapsed = elapsedSeconds(startMs);
  if (!progress) {
    log.debug(`  => MP3 done (${elapsed}s)`);
  }

  return { inputFile, outputFile, elapsed };
}

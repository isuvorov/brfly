import { access, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { execa } from 'execa';
import { DETECTION_CONFIDENCE_THRESHOLDS, DETECTION_MODELS, getLangName } from '../config.js';
import { getVideoDuration } from '../media/extractFrames.js';
import { resolveModelPath } from '../models/model.js';
import type { DetectLanguageResult, ProgressCallback } from '../types.js';
import { log } from '../utils/log.js';
import { elapsedSeconds } from '../utils/timing.js';

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export function parseLanguageDetection(
  stderr: string,
): { language: string; confidence: number } | null {
  const match = stderr.match(/auto-detected language:\s*(\w+)\s*\(p\s*=\s*([\d.]+)\)/);
  if (!match) return null;
  return { language: match[1], confidence: parseFloat(match[2]) };
}

async function extractSample(mp3File: string, duration: number): Promise<string | null> {
  // For very short files, no extraction needed
  if (duration <= 30) return null;

  const midpoint = Math.max(0, Math.floor(duration / 2) - 15);
  const sampleDuration = Math.min(30, duration - midpoint);
  const tmpFile = join(tmpdir(), `brfly-detect-${Date.now()}.mp3`);

  await execa('ffmpeg', [
    '-y',
    '-ss',
    String(midpoint),
    '-t',
    String(sampleDuration),
    '-i',
    mp3File,
    '-vn',
    '-acodec',
    'libmp3lame',
    '-q:a',
    '5',
    tmpFile,
  ]);

  return tmpFile;
}

async function runDetection(
  modelPath: string,
  modelLabel: string,
  audioFile: string,
  threads: number | undefined,
  progress: ProgressCallback | undefined,
): Promise<{ language: string; confidence: number } | null> {
  if (progress) {
    progress.updateOutput(`Trying ${modelLabel}...`);
  } else {
    log.debug(`Language detection: trying model ${modelLabel}`);
  }

  const outBase = join(tmpdir(), `brfly-detect-out-${Date.now()}`);
  const whisperArgs = [
    '--model',
    modelPath,
    '--language',
    'auto',
    '--output-srt',
    '--output-file',
    outBase,
    audioFile,
  ];

  if (threads !== undefined && threads > 0) {
    whisperArgs.push('--threads', threads.toString());
  }

  try {
    const subprocess = execa('whisper-cli', whisperArgs, {
      stdout: 'pipe',
      stderr: 'pipe',
    });

    // Suppress unhandled rejection when we intentionally kill the process
    subprocess.catch(() => {});

    let result: { language: string; confidence: number } | null = null;

    result = await new Promise<{ language: string; confidence: number } | null>((resolve) => {
      let stderrOutput = '';
      subprocess.stderr?.on('data', (chunk: Buffer) => {
        stderrOutput += chunk.toString();
        const parsed = parseLanguageDetection(stderrOutput);
        if (parsed && !result) {
          result = parsed;
          resolve(parsed);
          // Kill the process — we only need the detection line
          subprocess.kill();
        }
      });
      // If process ends without detection
      subprocess.on('close', () => {
        if (!result) resolve(null);
      });
    });

    // Clean up temp output files
    for (const ext of ['.srt', '.txt']) {
      await unlink(`${outBase}${ext}`).catch(() => {});
    }

    return result;
  } catch {
    if (!progress) {
      log.debug(`  ${modelLabel}: whisper-cli failed, skipping`);
    }
    return null;
  }
}

export async function detectLanguage(
  mp3File: string,
  userModelPath: string,
  threads?: number,
  progress?: ProgressCallback,
): Promise<DetectLanguageResult> {
  const startMs = Date.now();

  const duration = await getVideoDuration(mp3File);
  const sampleFile = await extractSample(mp3File, duration);
  const audioFile = sampleFile ?? mp3File;

  try {
    // Build list of models to try: detection models first, then user's transcription model as fallback
    const modelsToTry: Array<{ path: string; label: string; threshold: number }> = [];

    for (const model of DETECTION_MODELS) {
      try {
        const path = await resolveModelPath(model, undefined, true);
        modelsToTry.push({
          path,
          label: model,
          threshold: DETECTION_CONFIDENCE_THRESHOLDS[model] ?? 0,
        });
      } catch {
        // Model not installed, skip
      }
    }

    // If no detection models found, use the user's transcription model
    if (modelsToTry.length === 0) {
      modelsToTry.push({
        path: userModelPath,
        label: basename(userModelPath)
          .replace(/^ggml-/, '')
          .replace(/\.bin$/, ''),
        threshold: 0,
      });
    }

    for (const { path, label, threshold } of modelsToTry) {
      const detected = await runDetection(path, label, audioFile, threads, progress);
      if (detected) {
        const elapsed = elapsedSeconds(startMs);

        if (detected.confidence >= threshold) {
          const langName = getLangName(detected.language);
          if (progress) {
            progress.updateOutput(
              `Detected: ${langName} (${detected.language}, p=${detected.confidence.toFixed(2)})`,
            );
          } else {
            log.debug(
              `Detected language: ${langName} (${detected.language}) [${label}, p=${detected.confidence.toFixed(2)}, ${elapsed}s]`,
            );
          }

          return {
            language: detected.language,
            confidence: detected.confidence,
            detectionModel: label,
            elapsed,
          };
        }

        if (!progress) {
          log.debug(
            `  ${label}: ${detected.language} (p=${detected.confidence.toFixed(2)}) — below threshold ${threshold}`,
          );
        }
      }
    }

    const elapsed = elapsedSeconds(startMs);
    if (progress) {
      progress.updateOutput('Fallback: English (en)');
    } else {
      log.debug(`Language detection: no confident result, falling back to English [${elapsed}s]`);
    }

    return { language: 'en', confidence: 0, detectionModel: 'fallback', elapsed };
  } finally {
    if (sampleFile && (await fileExists(sampleFile))) {
      await unlink(sampleFile).catch(() => {});
    }
  }
}

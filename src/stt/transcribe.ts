import { access, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { execa } from 'execa';
import { SRT_MONITOR_INTERVAL_MS } from '../config.js';
import type { ProgressCallback, SrtBlock, TranscribeResult } from '../types.js';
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

export function parseSrtBlocks(srtContent: string): SrtBlock[] {
  const blocks = srtContent.trim().split(/\n\n+/);
  const result: SrtBlock[] = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    if (lines.length < 3) continue;
    const timecode = lines[1].trim();
    const text = lines.slice(2).join('\n').trim();
    if (text) result.push({ timecode, text });
  }
  return result;
}

export function deduplicateSrt(srtContent: string): string {
  const blocks = parseSrtBlocks(srtContent);
  const unique: Array<{ timecode: string; text: string }> = [];
  let lastText = '';
  for (const block of blocks) {
    if (block.text === lastText) continue;
    unique.push(block);
    lastText = block.text;
  }
  return (
    unique.map((b, i) => `${i + 1}\n${b.timecode}\n${b.text}`).join('\n\n') +
    (unique.length > 0 ? '\n' : '')
  );
}

export function parseSrtToText(srtContent: string): string {
  const blocks = parseSrtBlocks(srtContent);
  const textLines: string[] = [];
  let lastText = '';
  for (const block of blocks) {
    if (block.text === lastText) continue;
    textLines.push(block.text);
    lastText = block.text;
  }
  return textLines.join('\n') + (textLines.length > 0 ? '\n' : '');
}

export async function transcribeWithWhisper(
  mp3File: string,
  outputDir: string,
  modelPath: string,
  name: string,
  language: string,
  model: string,
  threads?: number,
  progress?: ProgressCallback,
): Promise<TranscribeResult> {
  const srtOutFile = join(outputDir, `${name}.${model}.srt`);
  const txtFile = join(outputDir, `${name}.${model}.txt`);
  const txtDir = dirname(txtFile);
  const mp3Dir = dirname(mp3File);

  const mp3Name = mp3Dir === txtDir ? basename(mp3File) : mp3File;
  const txtName = mp3Dir === txtDir ? basename(txtFile) : txtFile;
  if (progress) {
    progress.updateOutput(`${mp3Name} => ${txtName}`);
  } else {
    log.debug(`Transcribing: ${mp3Name} => ${txtName}`);
  }

  // whisper-cli writes to this temp SRT, we copy to {name}.{model}.srt
  const whisperSrtFile = join(outputDir, `${name}.srt`);
  // whisper-cli uses --output-file without extension, it appends .srt itself
  const outputFileBase = join(outputDir, name);

  const whisperArgs = [
    '--model',
    modelPath,
    '--language',
    language,
    '--output-srt',
    '--output-file',
    outputFileBase,
    mp3File,
  ];

  if (threads !== undefined && threads > 0) {
    whisperArgs.push('--threads', threads.toString());
  }

  const startMs = Date.now();

  const subprocess = execa('whisper-cli', whisperArgs, {
    stdout: 'pipe',
    stderr: 'pipe',
  });

  // Monitor SRT file and incrementally write both .srt and .txt
  let lastSize = 0;
  const monitorInterval = setInterval(async () => {
    try {
      if (await fileExists(whisperSrtFile)) {
        const stats = await stat(whisperSrtFile);
        if (stats.size > lastSize) {
          const srtContent = await readFile(whisperSrtFile, 'utf-8');
          await writeFile(srtOutFile, deduplicateSrt(srtContent), 'utf-8');
          await writeFile(txtFile, parseSrtToText(srtContent), 'utf-8');
          lastSize = stats.size;
        }
      }
    } catch {
      // Ignore monitoring errors
    }
  }, SRT_MONITOR_INTERVAL_MS);

  // Stream stdout — show recognized text in real-time, deduplicate
  let lastStdoutText = '';
  subprocess.stdout?.on('data', (chunk: Buffer) => {
    const text = chunk.toString();
    const lines = text.split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith('[')) {
        const match = trimmed.match(/^\[(\d+):(\d+):(\d+)\.\d+\s*-->.*?\]\s*(.*)/);
        if (match?.[4].trim()) {
          const h = parseInt(match[1], 10);
          const m = match[2];
          const s = match[3];
          const short = h > 0 ? `[${h}:${m}:${s}]` : `[${m}:${s}]`;
          const spokenText = match[4].trim();
          if (progress) {
            if (spokenText !== lastStdoutText) {
              progress.updateOutput(`${short} ${spokenText}`);
              lastStdoutText = spokenText;
            }
          } else {
            if (spokenText === lastStdoutText) {
              log.trace(`${short} ...`);
            } else {
              log.trace(`${short} ${spokenText}`);
              lastStdoutText = spokenText;
            }
          }
        }
      }
    }
  });

  // Stream stderr (progress)
  subprocess.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString();
    if (progress) {
      const pctMatch = text.match(/(\d+)%/);
      if (pctMatch) {
        progress.updateOutput(`${pctMatch[1]}%`);
      }
    } else {
      if (text.includes('%') || text.includes('Processing') || text.includes('Detected')) {
        process.stderr.write(chunk);
      }
    }
  });

  try {
    await subprocess;
  } finally {
    clearInterval(monitorInterval);
  }

  // Final write of both files
  if (await fileExists(whisperSrtFile)) {
    const srtContent = await readFile(whisperSrtFile, 'utf-8');
    await writeFile(srtOutFile, deduplicateSrt(srtContent), 'utf-8');
    await writeFile(txtFile, parseSrtToText(srtContent), 'utf-8');
    await unlink(whisperSrtFile);
  } else if (!(await fileExists(txtFile))) {
    await writeFile(srtOutFile, '', 'utf-8');
    await writeFile(txtFile, '', 'utf-8');
  }

  const elapsed = elapsedSeconds(startMs);
  if (!progress) {
    log.debug(`Transcription completed: ${srtOutFile}, ${txtFile}`);
  }

  return { mp3File, txtFile, srtFile: srtOutFile, elapsed };
}

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import { SPEECH_SAMPLE_RATE } from '../config.js';
import type { SpeechSegment } from '../types.js';

export interface WhisperRunOptions {
  modelPath: string;
  language: string;
  threads: number;
  /** ggml Silero VAD (`brfly pull silero-vad:ggml`): whisper skips silence, which stops it from looping or dropping long stretches */
  vadModelPath?: string;
  /** false runs on CPU only (`--no-gpu`) */
  gpu?: boolean;
  /** Kills ffmpeg / whisper-cli when the caller went away */
  signal?: AbortSignal;
}

function parseSrtTime(value: string): number {
  const match = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(value);
  if (!match) return 0;
  const [, h, m, s, ms] = match;
  return Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000;
}

/** whisper-cli SRT → timed segments */
export function parseSrtSegments(srt: string): SpeechSegment[] {
  const segments: SpeechSegment[] = [];
  for (const block of srt.trim().split(/\n\s*\n/)) {
    const lines = block.split('\n');
    const timing = lines.findIndex((line) => line.includes('-->'));
    if (timing < 0) continue;
    const [from, to] = lines[timing].split('-->');
    const text = lines
      .slice(timing + 1)
      .join(' ')
      .trim();
    if (text) segments.push({ start: parseSrtTime(from), end: parseSrtTime(to), text });
  }
  return segments;
}

export function whisperCliArgs(
  opts: WhisperRunOptions,
  inputs: string[],
  outBase?: string,
): string[] {
  const args = [
    '--model',
    opts.modelPath,
    '--language',
    opts.language,
    '--threads',
    String(opts.threads),
    '--no-prints',
  ];
  if (opts.vadModelPath) args.push('--vad', '--vad-model', opts.vadModelPath);
  if (opts.gpu === false) args.push('--no-gpu');
  if (outBase) args.push('--output-srt', '--output-file', outBase);
  else args.push('--output-srt');
  for (const input of inputs) args.push('--file', input);
  return args;
}

/** Any ffmpeg-readable media → 16 kHz WAV → whisper-cli → timed segments */
export async function transcribeWhisperSegments(
  inputFile: string,
  opts: WhisperRunOptions,
): Promise<SpeechSegment[]> {
  const workDir = await mkdtemp(join(tmpdir(), 'brfly-whisper-'));
  try {
    const wavFile = join(workDir, 'audio.wav');
    const outBase = join(workDir, 'audio');
    await execa(
      'ffmpeg',
      [
        '-nostdin',
        '-loglevel',
        'error',
        '-i',
        inputFile,
        '-vn',
        '-ac',
        '1',
        '-ar',
        String(SPEECH_SAMPLE_RATE),
        wavFile,
      ],
      { cancelSignal: opts.signal },
    );
    await execa('whisper-cli', whisperCliArgs(opts, [wavFile], outBase), {
      cancelSignal: opts.signal,
    });
    return parseSrtSegments(await readFile(`${outBase}.srt`, 'utf-8'));
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

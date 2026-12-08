import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { execa } from 'execa';
import yargs from 'yargs';
import {
  DEFAULT_LANGUAGE,
  PARAGRAPH_PAUSE_SECONDS,
  QUICK_TEXT_COMMANDS,
  SENTENCE_PARAGRAPH_PAUSE_SECONDS,
  SPEECH_MODELS_DIR,
  SPEECH_SAMPLE_RATE,
} from '../config.js';
import { resolveModelPath } from '../models/model.js';
import { ensureWhisperModel } from '../models/modelStore.js';
import { DEFAULT_SPEECH_MODEL, resolveModelName } from '../models/registry.js';
import { ensureGigaamModels, transcribeWithGigaam } from '../stt/gigaam.js';
import { deduplicateSrt, parseSrtToText } from '../stt/transcribe.js';
import type { GigaamModelPaths, QuickTextOptions, SpeechSegment } from '../types.js';

type SpeechEngine =
  | { kind: 'gigaam'; paths: GigaamModelPaths }
  | { kind: 'whisper'; modelPath: string };

const DEFAULT_THREADS = Math.min(8, availableParallelism());

/**
 * `brfly t <file>` / `brfly text <file>` — quick voice-to-text to stdout.
 * An existing path named `t` or `text` keeps the original batch mode.
 */
export function isQuickTextCommand(args: string[]): boolean {
  const first = args[0];
  return (QUICK_TEXT_COMMANDS as readonly string[]).includes(first) && !existsSync(first);
}

export function parseQuickTextArgs(args: string[]): QuickTextOptions {
  const argv = yargs(args.slice(1))
    .scriptName('brfly t')
    .usage('$0 <file...> [options]\n\nTranscribe voice/audio/video to text, printed to stdout')
    .option('srt', {
      type: 'boolean',
      description: 'Output SRT subtitles instead of plain text',
      default: false,
    })
    .option('model', {
      alias: 'm',
      type: 'string',
      description:
        'Model, pulled on first use (see: brfly list -a). gigaam = Russian + English with punctuation on CPU, whisper = any language',
      default: DEFAULT_SPEECH_MODEL,
    })
    .option('model-path', {
      type: 'string',
      description: 'Explicit path to a whisper .bin model file (uses whisper)',
    })
    .option('language', {
      alias: 'l',
      type: 'string',
      description: 'Language code (whisper engine only)',
      default: DEFAULT_LANGUAGE,
    })
    .option('threads', {
      alias: 't',
      type: 'number',
      description: 'Number of CPU threads',
      default: DEFAULT_THREADS,
    })
    .option('models-dir', {
      type: 'string',
      description: 'Where models are stored (env BRFLY_MODELS_DIR)',
      default: SPEECH_MODELS_DIR,
    })
    .demandCommand(1, 'Specify at least one file')
    .help()
    .alias('help', 'h')
    .version(false)
    .strict()
    .parseSync();

  return {
    files: argv._.map(String),
    srt: argv.srt,
    model: argv.model,
    modelPath: argv.modelPath,
    language: argv.language,
    threads: argv.threads,
    modelsDir: argv.modelsDir,
  };
}

export function formatSrtTime(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1000, 3)}`;
}

export function formatSrtBlock(index: number, segment: SpeechSegment): string {
  return `${index}\n${formatSrtTime(segment.start)} --> ${formatSrtTime(segment.end)}\n${segment.text}\n\n`;
}

const SENTENCE_END = /[.!?…]["»)]?$/;

/**
 * Separator printed before a phrase in plain-text mode. Phrases flow into one paragraph;
 * a new one starts after a pause that follows a finished sentence, or after any long pause.
 * VAD splits at the phrase-length limit leave almost no gap, so they never break a paragraph.
 */
export function phraseSeparator(prev: SpeechSegment | undefined, next: SpeechSegment): string {
  if (!prev) return '';
  const pause = next.start - prev.end;
  if (pause >= PARAGRAPH_PAUSE_SECONDS) return '\n\n';
  if (pause >= SENTENCE_PARAGRAPH_PAUSE_SECONDS && SENTENCE_END.test(prev.text)) return '\n\n';
  return ' ';
}

/** Resolves the model once for all files, pulling it if it is missing */
async function prepareEngine(opts: QuickTextOptions): Promise<SpeechEngine> {
  if (opts.modelPath) {
    return { kind: 'whisper', modelPath: await resolveModelPath('', opts.modelPath, true) };
  }
  const entry = resolveModelName(opts.model);
  if (entry.engine === 'gigaam') {
    return { kind: 'gigaam', paths: await ensureGigaamModels(opts.modelsDir, entry) };
  }
  if (entry.engine === 'whisper') {
    return { kind: 'whisper', modelPath: await ensureWhisperModel(entry, opts.modelsDir) };
  }
  throw new Error(`${entry.name} is not a speech recognition model`);
}

async function writeGigaam(
  file: string,
  paths: GigaamModelPaths,
  opts: QuickTextOptions,
  write: (s: string) => void,
): Promise<void> {
  let index = 0;
  let prev: SpeechSegment | undefined;
  for await (const segment of transcribeWithGigaam(file, paths, opts.threads)) {
    index += 1;
    write(
      opts.srt ? formatSrtBlock(index, segment) : phraseSeparator(prev, segment) + segment.text,
    );
    prev = segment;
  }
  if (!opts.srt && prev) write('\n');
}

async function writeWhisper(
  file: string,
  modelPath: string,
  opts: QuickTextOptions,
  write: (s: string) => void,
): Promise<void> {
  const workDir = await mkdtemp(join(tmpdir(), 'brfly-t-'));
  try {
    const wavFile = join(workDir, 'audio.wav');
    const outBase = join(workDir, 'audio');
    await execa('ffmpeg', [
      '-nostdin',
      '-loglevel',
      'error',
      '-i',
      file,
      '-vn',
      '-ac',
      '1',
      '-ar',
      String(SPEECH_SAMPLE_RATE),
      wavFile,
    ]);
    await execa('whisper-cli', [
      '--model',
      modelPath,
      '--language',
      opts.language,
      '--threads',
      String(opts.threads),
      '--no-prints',
      '--output-srt',
      '--output-file',
      outBase,
      wavFile,
    ]);
    const srt = await readFile(`${outBase}.srt`, 'utf-8');
    write(opts.srt ? deduplicateSrt(srt) : parseSrtToText(srt));
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

export async function runQuickText(opts: QuickTextOptions): Promise<void> {
  const write = (s: string) => process.stdout.write(s);
  const multiple = opts.files.length > 1;

  // Check inputs before a possibly long model download
  const missing = opts.files.find((file) => !existsSync(file));
  if (missing) throw new Error(`File not found: ${missing}`);
  const engine = await prepareEngine(opts);

  for (const [i, file] of opts.files.entries()) {
    if (multiple) write(`${i > 0 ? '\n' : ''}==> ${basename(file)} <==\n`);
    if (engine.kind === 'whisper') {
      await writeWhisper(file, engine.modelPath, opts, write);
    } else {
      await writeGigaam(file, engine.paths, opts, write);
    }
  }
}

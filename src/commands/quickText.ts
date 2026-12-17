import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { execa } from 'execa';
import yargs from 'yargs';
import {
  DEFAULT_LANGUAGE,
  QUICK_TEXT_COMMANDS,
  SPEECH_MODELS_DIR,
  SPEECH_SAMPLE_RATE,
} from '../config.js';
import { resolveModelPath } from '../models/model.js';
import { ensureWhisperModel } from '../models/modelStore.js';
import { DEFAULT_SPEECH_MODEL, isTransducerModel, resolveModelName } from '../models/registry.js';
import { createLazyAnalyzer } from '../server/runtime.js';
import type { SpeechAnalyzer } from '../server/speechService.js';
import {
  formatClock,
  formatSrt,
  formatSrtBlock,
  phraseSeparator,
  segmentsToText,
} from '../stt/format.js';
import { ensureGigaamModels, transcribeWithGigaam } from '../stt/gigaam.js';
import { createLlmRefiner, PRECISE_SETUP_HINT, resolvePreciseConfig } from '../stt/llmCorrect.js';
import { deduplicateSrt, parseSrtToText } from '../stt/transcribe.js';
import type {
  AnalysisResult,
  GigaamModelPaths,
  QuickTextOptions,
  SpeechRefiner,
  SpeechSegment,
} from '../types.js';
import { analysisArgOptions, pickAnalysisArgs } from './analysisArgs.js';
import { PRECISE_ARG_OPTIONS, pickPreciseArgs } from './preciseArgs.js';

type SpeechEngine =
  | { kind: 'gigaam'; paths: GigaamModelPaths }
  | { kind: 'whisper'; modelPath: string };

// Kept here for existing imports; the formatting itself lives in stt/format.ts
export { formatSrtBlock, formatSrtTime, phraseSeparator } from '../stt/format.js';

export const DEFAULT_THREADS = Math.min(8, availableParallelism());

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
        'Model, pulled on first use (see: brfly list -a). gigaam = Russian + English with punctuation on CPU, parakeet = 25 European languages on CPU, whisper = any language',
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
    .option('precise', {
      type: 'boolean',
      description:
        'Precise tier: GigaAM, then an LLM fixes names, terms and misheard words (needs --llm-url, --llm-model)',
      default: false,
    })
    .options(PRECISE_ARG_OPTIONS)
    .options(analysisArgOptions({ speakers: 'auto', events: true }))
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
    precise: argv.precise,
    ...pickPreciseArgs(argv),
    ...pickAnalysisArgs(argv),
  };
}

/** Resolves the model once for all files, pulling it if it is missing */
async function prepareEngine(opts: QuickTextOptions): Promise<SpeechEngine> {
  if (opts.modelPath) {
    return { kind: 'whisper', modelPath: await resolveModelPath('', opts.modelPath, true) };
  }
  const entry = resolveModelName(opts.model);
  if (isTransducerModel(entry)) {
    return { kind: 'gigaam', paths: await ensureGigaamModels(opts.modelsDir, entry) };
  }
  if (entry.engine === 'whisper') {
    return { kind: 'whisper', modelPath: await ensureWhisperModel(entry, opts.modelsDir) };
  }
  throw new Error(`${entry.name} is not a speech recognition model`);
}

/** Speakers on stderr after the transcript: how long each spoke, and how to name them */
function describeSpeakers(file: string, result: AnalysisResult): string {
  if (result.speakers.length < 2 && !result.speakers.some((s) => s.name)) return '';
  const parts = result.speakers.map((s) => `${s.label} ${formatClock(s.seconds)}`);
  const unnamed = result.speakers.find((s) => !s.name);
  const hint = unnamed
    ? `\nbrfly: name a voice once and it is recognized from then on: brfly voices add <name> "${file}" --speaker ${unnamed.label}`
    : '';
  return `brfly: speakers ${parts.join(', ')}${hint}\n`;
}

async function writeGigaam(
  file: string,
  paths: GigaamModelPaths,
  opts: QuickTextOptions,
  write: (s: string) => void,
  refine?: SpeechRefiner,
  analyze?: SpeechAnalyzer,
): Promise<void> {
  const segments = transcribeWithGigaam(file, paths, opts.threads);
  const wantsAnalysis = Boolean(analyze && (opts.speakers || opts.events));
  if (!refine && !wantsAnalysis) {
    // Plain mode prints phrases as they are decoded
    let index = 0;
    let prev: SpeechSegment | undefined;
    for await (const segment of segments) {
      index += 1;
      write(
        opts.srt ? formatSrtBlock(index, segment) : phraseSeparator(prev, segment) + segment.text,
      );
      prev = segment;
    }
    if (!opts.srt && prev) write('\n');
    return;
  }

  // Speakers are clustered over the whole recording and the LLM pass needs it all: collect first
  const all: SpeechSegment[] = [];
  for await (const segment of segments) all.push(segment);
  let result: AnalysisResult = { segments: all, speakers: [], events: [] };
  if (wantsAnalysis && analyze && all.length > 0) {
    try {
      result = await analyze(file, all, { speakers: opts.speakers, events: opts.events });
    } catch (error) {
      // Speakers and sounds are extras: no network for their models must not cost the transcript
      process.stderr.write(
        `brfly: speakers/sounds skipped: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}\n`,
      );
    }
  }
  let final = result.segments;
  if (refine) {
    final = (await refine(result.segments)).map((s, i) => ({
      ...s,
      ...(result.segments[i]?.speaker ? { speaker: result.segments[i].speaker } : {}),
    }));
  }
  if (opts.srt) write(formatSrt(final, result.events));
  else if (final.length || result.events.length) write(`${segmentsToText(final, result.events)}\n`);
  process.stderr.write(describeSpeakers(file, result));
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

  // `brfly t file | head` closes stdout early; that is not an error
  process.stdout.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EPIPE') process.exit(0);
    throw error;
  });

  // Check inputs and settings before a possibly long model download
  const missing = opts.files.find((file) => !existsSync(file));
  if (missing) throw new Error(`File not found: ${missing}`);
  let refine: SpeechRefiner | undefined;
  if (opts.precise) {
    const config = resolvePreciseConfig(opts);
    if (!config) throw new Error(`--precise: ${PRECISE_SETUP_HINT}`);
    refine = await createLlmRefiner(config);
  }
  const engine = await prepareEngine(opts);
  if (refine && engine.kind === 'whisper') {
    throw new Error('--precise runs GigaAM or Parakeet, not whisper');
  }

  const analyze =
    engine.kind === 'gigaam' && (opts.speakers || opts.events)
      ? createLazyAnalyzer(opts.modelsDir, opts.threads)
      : undefined;
  for (const [i, file] of opts.files.entries()) {
    if (multiple) write(`${i > 0 ? '\n' : ''}==> ${basename(file)} <==\n`);
    if (engine.kind === 'whisper') {
      await writeWhisper(file, engine.modelPath, opts, write);
    } else {
      await writeGigaam(file, engine.paths, opts, write, refine, analyze);
    }
  }
}

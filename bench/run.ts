// `bun run bench` — WER on Golos and speed on a long recording for every speech engine brfly has.
// See docs/benchmarks.md for the setup and the latest numbers.
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { availableParallelism, cpus, platform } from 'node:os';
import { basename, join } from 'node:path';
import { execa } from 'execa';
import yargs from 'yargs';
import { DATA_HOME, SPEECH_MODELS_DIR } from '../src/config.js';
import { ensureWhisperModel, pullModel } from '../src/models/modelStore.js';
import { getGigaamModelPaths, modelLocation, resolveModelName } from '../src/models/registry.js';
import { formatSrt, segmentsToText } from '../src/stt/format.js';
import { createGigaamRecognizer } from '../src/stt/gigaam.js';
import { correctSegments, parseDictionary } from '../src/stt/llmCorrect.js';
import {
  parseSrtSegments,
  transcribeWhisperSegments,
  whisperCliArgs,
} from '../src/stt/whisperSegments.js';
import type { SpeechSegment } from '../src/types.js';
import { ensureGolos, GOLOS_SUBSETS, type GolosSubset } from './golos.js';
import { corpusWer, normalizeWords } from './wer.js';

interface Engine {
  id: string;
  label: string;
  transcribeFiles(files: string[]): Promise<string[]>;
  transcribeLong(file: string): Promise<SpeechSegment[]>;
}

interface EngineResult {
  id: string;
  label: string;
  loadSeconds: number;
  golos: Record<string, { wer: number; utterances: number; audioSeconds: number; seconds: number }>;
  long?: { file: string; audioSeconds: number; seconds: number; words: number; segments: number };
  error?: string;
}

const ENGINE_IDS = ['gigaam', 'gigaam-llm', 'whisper-turbo', 'parakeet'] as const;
const DEFAULT_LONG_FILE = 'test-assets/2026-02-16 10-45-58.mp3';
const log = (message: string) => process.stderr.write(`${message}\n`);

const argv = yargs(process.argv.slice(2))
  .scriptName('bun run bench')
  .option('engines', {
    type: 'string',
    default: ENGINE_IDS.join(','),
    description: `Comma-separated: ${ENGINE_IDS.join(', ')}`,
  })
  .option('golos', {
    type: 'string',
    default: Object.keys(GOLOS_SUBSETS).join(','),
    description: 'Golos test subsets for WER ("" to skip)',
  })
  .option('limit', { type: 'number', default: 300, description: 'Utterances per Golos subset' })
  .option('long', {
    type: 'string',
    default: existsSync(DEFAULT_LONG_FILE) ? DEFAULT_LONG_FILE : '',
    description: 'Long recording timed end to end ("" to skip)',
  })
  .option('threads', { type: 'number', default: Math.min(8, availableParallelism()) })
  .option('cpu', {
    type: 'boolean',
    default: false,
    description: 'Run whisper on CPU only (as in a pod)',
  })
  .option('label', {
    type: 'string',
    default: `${platform()}-${cpus()[0]?.model ?? 'cpu'}`.replace(/[^\w.-]+/g, '-'),
    description: 'Name of this machine in the results file',
  })
  .option('dict', { type: 'string', description: 'Names/terms for the LLM pass, one per line' })
  .option('models-dir', { type: 'string', default: SPEECH_MODELS_DIR })
  .option('out', {
    type: 'string',
    default: process.env.BRFLY_BENCH_DIR || join(DATA_HOME, 'brfly', 'bench'),
    description: 'Dataset cache and transcripts (env BRFLY_BENCH_DIR)',
  })
  .strict()
  .help()
  .parseSync();

async function transducerEngine(id: string, label: string, model: string): Promise<Engine> {
  const entry = resolveModelName(model);
  await pullModel(entry, argv.modelsDir);
  const recognizer = await createGigaamRecognizer(
    getGigaamModelPaths(argv.modelsDir, entry),
    argv.threads,
  );
  const collect = async (file: string) => {
    const segments: SpeechSegment[] = [];
    for await (const segment of recognizer.transcribe(file)) segments.push(segment);
    return segments;
  };
  return {
    id,
    label,
    async transcribeFiles(files) {
      const texts: string[] = [];
      for (const file of files) texts.push(segmentsToText(await collect(file)));
      return texts;
    },
    transcribeLong: collect,
  };
}

async function llmEngine(base: Engine): Promise<Engine> {
  const baseUrl = process.env.BRFLY_LLM_BASE_URL;
  const model = process.env.BRFLY_LLM_MODEL;
  if (!baseUrl || !model) {
    throw new Error(
      'set BRFLY_LLM_BASE_URL (OpenAI-compatible, e.g. LiteLLM …/v1) and BRFLY_LLM_MODEL',
    );
  }
  const dictionary = argv.dict ? parseDictionary(await readFile(argv.dict, 'utf-8')) : [];
  const opts = { baseUrl, model, apiKey: process.env.BRFLY_LLM_API_KEY, dictionary };
  return {
    id: 'gigaam-llm',
    label: `GigaAM v4 + ${model}`,
    async transcribeFiles(files) {
      const texts = await base.transcribeFiles(files);
      const segments = texts.map((text, i) => ({ start: i, end: i, text }));
      return (await correctSegments(segments, opts)).map((s) => s.text);
    },
    async transcribeLong(file) {
      return correctSegments(await base.transcribeLong(file), opts);
    },
  };
}

async function whisperEngine(): Promise<Engine> {
  const modelPath = await ensureWhisperModel(resolveModelName('whisper:turbo'), argv.modelsDir);
  const vadEntry = resolveModelName('silero-vad:ggml');
  await pullModel(vadEntry, argv.modelsDir);
  const opts = {
    modelPath,
    language: 'ru',
    threads: argv.threads,
    vadModelPath: modelLocation(vadEntry, argv.modelsDir),
    gpu: !argv.cpu,
  };
  return {
    id: 'whisper-turbo',
    label: `Whisper large-v3-turbo + VAD (${argv.cpu ? 'CPU' : 'GPU'})`,
    async transcribeFiles(files) {
      // One whisper-cli run per 100 files: the model loads once, each input gets <input>.srt
      for (let i = 0; i < files.length; i += 100) {
        await execa('whisper-cli', whisperCliArgs(opts, files.slice(i, i + 100)));
      }
      const texts: string[] = [];
      for (const file of files) {
        const srt = existsSync(`${file}.srt`) ? await readFile(`${file}.srt`, 'utf-8') : '';
        texts.push(segmentsToText(parseSrtSegments(srt)));
      }
      return texts;
    },
    transcribeLong: (file) => transcribeWhisperSegments(file, opts),
  };
}

async function createEngine(id: string, cache: Map<string, Engine>): Promise<Engine> {
  switch (id) {
    case 'gigaam':
      return transducerEngine('gigaam', 'GigaAM v4', 'gigaam:v4');
    case 'gigaam-llm': {
      const base = cache.get('gigaam') ?? (await createEngine('gigaam', cache));
      return llmEngine(base);
    }
    case 'parakeet':
      return transducerEngine('parakeet', 'Parakeet TDT 0.6B v3', 'parakeet:v3');
    case 'whisper-turbo':
      return whisperEngine();
    default:
      throw new Error(`Unknown engine "${id}". Known: ${ENGINE_IDS.join(', ')}`);
  }
}

async function audioSeconds(file: string): Promise<number> {
  const { stdout } = await execa('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'csv=p=0',
    file,
  ]);
  return Number(stdout.trim());
}

const elapsed = (start: number) => (performance.now() - start) / 1000;
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const speed = (audio: number, seconds: number) => `${(audio / seconds).toFixed(0)}×`;

function renderTable(results: EngineResult[], subsets: string[]): string {
  const head = [
    'Engine',
    ...subsets.map((s) => `WER Golos ${s}`),
    'Golos ×RT',
    'Long file',
    'Long ×RT',
  ];
  const rows = results.map((r) => {
    if (r.error) return [r.label, ...subsets.map(() => '—'), '—', r.error, '—'];
    const golos = Object.values(r.golos);
    const gAudio = golos.reduce((a, g) => a + g.audioSeconds, 0);
    const gTime = golos.reduce((a, g) => a + g.seconds, 0);
    return [
      r.label,
      ...subsets.map((s) => (r.golos[s] ? pct(r.golos[s].wer) : '—')),
      gTime > 0 ? speed(gAudio, gTime) : '—',
      r.long ? `${r.long.seconds.toFixed(1)} s, ${r.long.words} words` : '—',
      r.long ? speed(r.long.audioSeconds, r.long.seconds) : '—',
    ];
  });
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
  return [line(head), line(head.map(() => '---')), ...rows.map(line)].join('\n');
}

async function main() {
  const engineIds = argv.engines
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const subsets = argv.golos
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean) as GolosSubset[];
  const datasets = new Map<string, Awaited<ReturnType<typeof ensureGolos>>>();
  for (const subset of subsets) {
    datasets.set(subset, await ensureGolos(subset, argv.limit, argv.out, log));
  }
  const longAudio = argv.long ? await audioSeconds(argv.long) : 0;
  const transcriptsDir = join(argv.out, 'transcripts', argv.label);
  await mkdir(transcriptsDir, { recursive: true });

  const cache = new Map<string, Engine>();
  const results: EngineResult[] = [];
  for (const id of engineIds) {
    const result: EngineResult = { id, label: id, loadSeconds: 0, golos: {} };
    results.push(result);
    try {
      let start = performance.now();
      const engine = await createEngine(id, cache);
      cache.set(id, engine);
      result.label = engine.label;
      result.loadSeconds = elapsed(start);

      for (const [subset, utterances] of datasets) {
        log(`bench: ${engine.label} on Golos ${subset} (${utterances.length})`);
        start = performance.now();
        const hyps = await engine.transcribeFiles(utterances.map((u) => u.file));
        const seconds = elapsed(start);
        const pairs = utterances.map((u, i) => ({ ref: u.ref, hyp: hyps[i] ?? '' }));
        result.golos[subset] = {
          wer: corpusWer(pairs),
          utterances: utterances.length,
          audioSeconds: utterances.reduce((a, u) => a + u.seconds, 0),
          seconds,
        };
        await writeFile(
          join(transcriptsDir, `golos-${subset}.${id}.tsv`),
          pairs.map((p, i) => `${utterances[i].id}\t${p.ref}\t${p.hyp}`).join('\n'),
        );
      }

      if (argv.long) {
        log(`bench: ${engine.label} on ${basename(argv.long)}`);
        start = performance.now();
        const segments = await engine.transcribeLong(argv.long);
        const seconds = elapsed(start);
        result.long = {
          file: basename(argv.long),
          audioSeconds: longAudio,
          seconds,
          words: normalizeWords(segmentsToText(segments)).length,
          segments: segments.length,
        };
        await writeFile(join(transcriptsDir, `long.${id}.srt`), formatSrt(segments));
      }
    } catch (error) {
      result.error = (error as Error).message.split('\n')[0];
      log(`bench: ${id} failed: ${result.error}`);
    }
  }

  const resultsDir = join(import.meta.dir, 'results');
  await mkdir(resultsDir, { recursive: true });
  const report = {
    label: argv.label,
    date: new Date().toISOString(),
    cpu: cpus()[0]?.model,
    threads: argv.threads,
    whisperDevice: argv.cpu ? 'cpu' : 'gpu',
    golosLimit: argv.limit,
    results,
  };
  await writeFile(join(resultsDir, `${argv.label}.json`), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${renderTable(results, subsets)}\n`);
  log(`bench: transcripts in ${transcriptsDir}, results in bench/results/${argv.label}.json`);
}

await main();

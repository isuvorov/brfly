import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import { DEFAULT_LANGUAGE } from '../config.js';
import {
  ensureWhisperModel,
  findWhisperModel,
  isModelInstalled,
  pullModel,
} from '../models/modelStore.js';
import {
  isTransducerModel,
  modelAliases,
  modelLocation,
  resolveModelName,
  servedName,
} from '../models/registry.js';
import {
  type AudioAnalyzer,
  createAudioAnalyzer,
  ensureAnalyzerModels,
} from '../stt/audioAnalysis.js';
import { createGigaamRecognizer, ensureGigaamModels } from '../stt/gigaam.js';
import { createLlmRefiner, PRECISE_MODEL_SUFFIX, resolvePreciseConfig } from '../stt/llmCorrect.js';
import { loadVoices } from '../stt/voices.js';
import { transcribeWhisperSegments } from '../stt/whisperSegments.js';
import type {
  ModelEntry,
  PreciseOptions,
  SpeechSegment,
  SpeechTranscribeOptions,
} from '../types.js';
import { logError, logEvent } from './logger.js';
import {
  createSpeechService,
  type SpeechAnalyzer,
  type SpeechEngine,
  type SpeechService,
} from './speechService.js';

/**
 * Speakers and sound events on demand: each model is pulled and loaded the first time a job
 * asks for it, and the voice library is read on every job, so a voice added with
 * `brfly voices add` is recognized without a restart.
 */
export function createLazyAnalyzer(modelsDir: string, threads: number): SpeechAnalyzer {
  let loaded: { speakers: boolean; events: boolean; analyzer: Promise<AudioAnalyzer> } | undefined;
  return async (file, segments, options) => {
    const speakers = Boolean(options.speakers) || Boolean(loaded?.speakers);
    const events = Boolean(options.events) || Boolean(loaded?.events);
    if (!loaded || speakers !== loaded.speakers || events !== loaded.events) {
      const analyzer = ensureAnalyzerModels(modelsDir, { speakers, events }).then((paths) =>
        createAudioAnalyzer(paths, threads),
      );
      loaded = { speakers, events, analyzer };
      analyzer.catch(() => {
        loaded = undefined;
      });
    }
    const voices = options.speakers ? (await loadVoices()).voices : [];
    return (await loaded.analyzer).analyze(file, segments, { ...options, voices });
  };
}

export interface ServiceSetup extends PreciseOptions {
  /** The default model: a request that names none gets it */
  model: string;
  /** More models to serve, each loaded on its first request (BRFLY_MODELS) */
  models?: readonly string[];
  /** false: a model that is not installed is not served (a pod without egress); default true */
  pull?: boolean;
  threads: number;
  modelsDir: string;
  /** Load the default model on the first job instead of now: `brfly mcp` must answer the handshake at once */
  lazy?: boolean;
}

/** `whisper-cli` somewhere on PATH: whisper models are served only then */
export function hasCommand(command: string, path = process.env.PATH ?? ''): boolean {
  return path
    .split(delimiter)
    .filter(Boolean)
    .some((dir) => {
      try {
        accessSync(join(dir, command), constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
}

/**
 * The catalog entries a setup asks for, the default first, each once. `gigaam-precise` in the
 * list means gigaam (the variant comes with an LLM); a model that is not speech recognition is an error.
 */
export function plannedModels(model: string, models: readonly string[] = []): ModelEntry[] {
  const out: ModelEntry[] = [];
  for (const raw of [model, ...models]) {
    const name = raw.trim();
    if (!name) continue;
    const entry = resolveModelName(
      name.endsWith(PRECISE_MODEL_SUFFIX) ? name.slice(0, -PRECISE_MODEL_SUFFIX.length) : name,
    );
    if (!isTransducerModel(entry) && entry.engine !== 'whisper') {
      throw new Error(`${entry.name} is not a speech recognition model`);
    }
    if (!out.some((e) => e.name === entry.name)) out.push(entry);
  }
  return out;
}

/** Comma- or space-separated model names, as BRFLY_MODELS and --models take them */
export function parseModelList(value: string | readonly string[] | undefined): string[] {
  const items = typeof value === 'string' ? [value] : (value ?? []);
  return items
    .flatMap((item) => item.split(/[\s,]+/))
    .map((item) => item.trim())
    .filter(Boolean);
}

/** A loader that runs once, and again after a failure (no network for the pull) */
function once<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => {
    pending ??= load().catch((error) => {
      pending = undefined;
      throw error;
    });
    return pending;
  };
}

function transducerEngine(entry: ModelEntry, setup: ServiceSetup) {
  const load = once(async () => {
    const paths = await ensureGigaamModels(setup.modelsDir, entry);
    return createGigaamRecognizer(paths, setup.threads);
  });
  async function* transcribe(file: string): AsyncGenerator<SpeechSegment> {
    yield* (await load()).transcribe(file);
  }
  return { load, transcribe };
}

/**
 * whisper.cpp through whisper-cli, one run per job: Metal on Apple Silicon (the Homebrew build),
 * CPU elsewhere. The model and the ggml Silero VAD (no looping on silence) are pulled on the
 * first job; without the VAD it still runs.
 */
function whisperEngine(entry: ModelEntry, setup: ServiceSetup) {
  const load = once(async () => {
    const modelPath = await ensureWhisperModel(entry, setup.modelsDir);
    const vad = resolveModelName('silero-vad:ggml');
    const vadModelPath = await pullModel(vad, setup.modelsDir)
      .then(() => modelLocation(vad, setup.modelsDir))
      .catch((error) => {
        logError('whisper runs without its VAD', error);
        return undefined;
      });
    return { modelPath, vadModelPath };
  });
  async function* transcribe(
    file: string,
    options: SpeechTranscribeOptions = {},
  ): AsyncGenerator<SpeechSegment> {
    const loaded = await load();
    const language = options.language?.trim() || DEFAULT_LANGUAGE;
    yield* await transcribeWhisperSegments(file, {
      ...loaded,
      language,
      threads: setup.threads,
      signal: options.signal,
    });
  }
  return { load, transcribe };
}

/** Why a planned model is left out of this process, or undefined when it is served */
async function unavailable(entry: ModelEntry, setup: ServiceSetup): Promise<string | undefined> {
  if (entry.engine === 'whisper' && !hasCommand('whisper-cli')) return 'no whisper-cli on PATH';
  if (setup.pull === false) {
    const installed =
      entry.engine === 'whisper'
        ? Boolean(await findWhisperModel(entry, setup.modelsDir))
        : (await isModelInstalled(entry, setup.modelsDir)) &&
          (await isModelInstalled(resolveModelName('silero-vad'), setup.modelsDir));
    if (!installed) return `not installed, and pulling is off (brfly pull ${entry.name})`;
  }
  return undefined;
}

/**
 * The SpeechService a long-lived process runs: every planned model that can run here, the
 * default loaded now (or on the first job when lazy), the others on their first job, plus
 * `<name>-precise` (gigaam-precise, parakeet-precise) when an LLM is configured.
 */
export async function createServiceFromSetup(setup: ServiceSetup): Promise<SpeechService> {
  const planned = plannedModels(setup.model, setup.models);
  const served: ModelEntry[] = [];
  for (const entry of planned) {
    const reason = await unavailable(entry, setup);
    if (reason) logEvent('skipped', servedName(entry), reason);
    else served.push(entry);
  }
  if (!served.length) {
    throw new Error(`None of the models can be served here: ${planned.map(servedName).join(', ')}`);
  }

  const precise = resolvePreciseConfig(setup);
  const refine = precise ? await createLlmRefiner(precise) : undefined;
  const engines: SpeechEngine[] = [];
  let first: (() => Promise<unknown>) | undefined;
  for (const entry of served) {
    const name = servedName(entry);
    const engine = isTransducerModel(entry)
      ? transducerEngine(entry, setup)
      : whisperEngine(entry, setup);
    first ??= engine.load;
    engines.push({
      name,
      aliases: modelAliases(entry),
      transcribe: engine.transcribe,
      // The LLM pass corrects GigaAM/Parakeet text; whisper has its own precise mode in batch
      variants:
        refine && isTransducerModel(entry) ? { [`${name}${PRECISE_MODEL_SUFFIX}`]: refine } : {},
    });
  }
  if (!setup.lazy && first) await first();

  return createSpeechService({
    engines,
    analyze: createLazyAnalyzer(setup.modelsDir, setup.threads),
    onAnalysisError: (error) =>
      logError('Speakers/sounds skipped, the transcript went out without them', error),
  });
}

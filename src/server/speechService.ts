import type {
  AnalysisOptions,
  AnalysisResult,
  SoundEvent,
  SpeakerSummary,
  SpeechRefiner,
  SpeechSegment,
  SpeechTranscriber,
} from '../types.js';
import { CancelledError } from './errors.js';

/**
 * The one place a long-lived brfly process recognizes speech. The OpenAI endpoint, MCP over
 * HTTP and MCP over stdio all call `run()`, so they share the loaded models, one queue and
 * one set of counters (/health, /metrics, the `status` tool).
 *
 * A process may serve several models (`gigaam`, `parakeet`, `whisper`): the job's `model`
 * picks one, each loads on its first job, and all of them wait in the same queue — they share
 * one CPU/GPU. A name the process does not serve is refused at once (UnknownModelError), never
 * answered by the default model: LiteLLM must see the error to go to its fallback.
 */

export type SpeechSource = 'openai' | 'mcp';

export interface SpeechJob {
  file: string;
  /**
   * Model the caller named: a served model (`parakeet`), its precise variant (`gigaam-precise`),
   * with `+speakers` / `+events` to ask for the analysis. Empty = the default model; an unknown
   * name is refused with UnknownModelError before anything is queued
   */
  model?: string;
  source: SpeechSource;
  /** Language hint (OpenAI `language`); whisper uses it, GigaAM/Parakeet detect on their own */
  language?: string;
  /** Aborted when the caller went away: a queued job never starts, a running one stops */
  signal?: AbortSignal;
  /** Every phrase as soon as it is recognized — MCP progress */
  onSegment?: (segment: SpeechSegment) => void;
  /** Who speaks, sound events */
  analysis?: AnalysisOptions;
}

/** The pass after recognition that finds speakers and sound events */
export type SpeechAnalyzer = (
  file: string,
  segments: SpeechSegment[],
  options: AnalysisOptions,
) => Promise<AnalysisResult>;

export interface SpeechResult {
  segments: SpeechSegment[];
  /** Filled when the job asked for speakers / events */
  speakers: SpeakerSummary[];
  events: SoundEvent[];
  /** The served name that answered: `gigaam`, `gigaam-precise`, `whisper:turbo` */
  model: string;
  /** End of the last phrase */
  audioSeconds: number;
  /** Time spent waiting for the queue */
  queuedMs: number;
  /** Recognition plus the second pass */
  ms: number;
}

export interface ModelCounters {
  requests: number;
  failed: number;
  audioSeconds: number;
  processingSeconds: number;
}

export interface SpeechStats {
  /** The default model: a job that names none gets it */
  model: string;
  /** Every name a job may use, the default first */
  models: string[];
  variants: string[];
  startedAt: number;
  /** A job is being recognized right now */
  busy: boolean;
  /** Jobs waiting behind it */
  queued: number;
  cancelled: number;
  /** Per answering model and per source */
  byModel: Record<string, ModelCounters>;
  bySource: Record<SpeechSource, number>;
  lastError?: { at: number; message: string };
}

/** One recognizer a process serves */
export interface SpeechEngine {
  /** The name /v1/models lists and requests use: gigaam, parakeet, whisper:turbo */
  name: string;
  /** Other names for it (gigaam:v4, gigaam:latest); never listed, accepted in requests */
  aliases?: readonly string[];
  transcribe: SpeechTranscriber;
  /** Extra names: a job naming one gets this recognition plus that second pass (gigaam-precise) */
  variants?: Record<string, SpeechRefiner>;
}

export interface SpeechServiceOptions {
  /** Served models, the default first. Without it: `transcribe` + `model` + `variants` */
  engines?: readonly SpeechEngine[];
  transcribe?: SpeechTranscriber;
  /** Model id of the loaded recognizer, e.g. gigaam:v4 */
  model?: string;
  /** Extra model names: a job naming one gets the same recognition plus that second pass */
  variants?: Record<string, SpeechRefiner>;
  analyze?: SpeechAnalyzer;
  /** The analysis failed (no model, no network); the job still answers with the transcript */
  onAnalysisError?: (error: unknown) => void;
  now?: () => number;
}

export interface SpeechService {
  /** The default model */
  readonly model: string;
  readonly variants: string[];
  /** Every name a job may use: each engine, then its variants; the default first */
  readonly models: string[];
  /** What a name means here, or UnknownModelError — for answering 404 before an upload is saved */
  resolve(model: string | undefined): ResolvedModel;
  run(job: SpeechJob): Promise<SpeechResult>;
  stats(): SpeechStats;
}

/** A job named a model this process does not serve */
export class UnknownModelError extends Error {
  constructor(
    readonly requested: string,
    readonly available: readonly string[],
  ) {
    super(
      `The model "${requested}" is not served here. Available: ${available.join(', ')} (add +speakers or +events to any of them)`,
    );
    this.name = 'UnknownModelError';
  }
}

export interface ResolvedModel {
  /** Served name that answers: the engine's name or a variant's */
  model: string;
  engine: string;
  variant?: string;
  /** Asked for by `+speakers` / `+events` in the name */
  analysis: AnalysisOptions;
}

/** Name modifiers: `gigaam+speakers`, `gigaam-precise+speakers+events` */
export const MODEL_MODIFIERS = ['speakers', 'events'] as const;

interface NameTable {
  engines: ReadonlyArray<Pick<SpeechEngine, 'name' | 'aliases'> & { variants: string[] }>;
}

/**
 * Resolves a requested model name: a LiteLLM provider prefix (`openai/`) is dropped, `:latest`
 * too, `+speakers` / `+events` become analysis flags, the rest must be a served name, an alias of
 * one, or a variant. Pure, so the matching is tested without a model.
 */
export function resolveModel(requested: string | undefined, table: NameTable): ResolvedModel {
  const available = table.engines.flatMap((e) => [e.name, ...e.variants]);
  const raw = (requested ?? '').trim();
  const [head, ...flags] = raw.slice(raw.lastIndexOf('/') + 1).split('+');
  const analysis: AnalysisOptions = {};
  for (const flag of flags) {
    const key = flag.trim().toLowerCase();
    if (key === 'speakers') analysis.speakers = true;
    else if (key === 'events') analysis.events = true;
    else throw new UnknownModelError(raw, available);
  }
  const name = head
    .trim()
    .toLowerCase()
    .replace(/:latest$/, '');
  const fallback = table.engines[0];
  if (!name) {
    if (!fallback) throw new UnknownModelError(raw, available);
    return { model: fallback.name, engine: fallback.name, analysis };
  }
  for (const engine of table.engines) {
    if (engine.name === name || engine.aliases?.includes(name)) {
      return { model: engine.name, engine: engine.name, analysis };
    }
    if (engine.variants.includes(name)) {
      return { model: name, engine: engine.name, variant: name, analysis };
    }
  }
  throw new UnknownModelError(raw, available);
}

/** The variant a name refers to, as is or with a LiteLLM-style provider prefix (openai/gigaam-precise) */
export function variantName(
  model: string | undefined,
  variants: readonly string[],
): string | undefined {
  const name = (model ?? '').trim();
  if (variants.includes(name)) return name;
  const bare = name.slice(name.lastIndexOf('/') + 1);
  return variants.includes(bare) ? bare : undefined;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function enginesOf(options: SpeechServiceOptions): readonly SpeechEngine[] {
  if (options.engines?.length) return options.engines;
  if (!options.transcribe || !options.model) {
    throw new Error('createSpeechService needs engines, or transcribe and model');
  }
  // A request naming the family (`gigaam` for gigaam:v4) still reaches the one model
  const family = options.model.split(':')[0];
  return [
    {
      name: options.model,
      aliases: family === options.model ? [] : [family],
      transcribe: options.transcribe,
      variants: options.variants,
    },
  ];
}

export function createSpeechService(options: SpeechServiceOptions): SpeechService {
  const now = options.now ?? Date.now;
  const engines = enginesOf(options);
  const byName = new Map(engines.map((e) => [e.name, e]));
  const table: NameTable = {
    engines: engines.map((e) => ({
      name: e.name,
      aliases: e.aliases,
      variants: Object.keys(e.variants ?? {}),
    })),
  };
  const variants = table.engines.flatMap((e) => e.variants);
  const models = table.engines.flatMap((e) => [e.name, ...e.variants]);
  const defaultModel = engines[0].name;
  const stats: SpeechStats = {
    model: defaultModel,
    models,
    variants,
    startedAt: now(),
    busy: false,
    queued: 0,
    cancelled: 0,
    byModel: {},
    bySource: { openai: 0, mcp: 0 },
  };
  const counters = (model: string) => {
    stats.byModel[model] ??= { requests: 0, failed: 0, audioSeconds: 0, processingSeconds: 0 };
    return stats.byModel[model];
  };
  const resolve = (model: string | undefined) => resolveModel(model, table);

  // Recognition is CPU/GPU-bound and the models share the machine: one job at a time, in order
  let tail: Promise<unknown> = Promise.resolve();
  function exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  }

  async function recognize(engine: SpeechEngine, job: SpeechJob): Promise<SpeechSegment[]> {
    const found: SpeechSegment[] = [];
    const segments = engine.transcribe(job.file, { language: job.language, signal: job.signal });
    for await (const segment of segments) {
      // Leaving the loop closes the generator, which stops ffmpeg
      if (job.signal?.aborted) throw new CancelledError();
      found.push(segment);
      job.onSegment?.(segment);
    }
    if (job.signal?.aborted) throw new CancelledError();
    return found;
  }

  async function run(job: SpeechJob): Promise<SpeechResult> {
    // Throws before anything is counted or queued: a wrong name costs nothing
    const target = resolve(job.model);
    const engine = byName.get(target.engine) as SpeechEngine;
    const refine = target.variant ? engine.variants?.[target.variant] : undefined;
    const analysis: AnalysisOptions = {
      speakers: target.analysis.speakers || job.analysis?.speakers || false,
      events: target.analysis.events || job.analysis?.events || false,
    };
    const model = target.model;
    const entry = counters(model);
    entry.requests += 1;
    stats.bySource[job.source] += 1;
    const enqueued = now();
    let started = enqueued;
    stats.queued += 1;
    try {
      const recognized = await exclusive(async () => {
        stats.queued -= 1;
        started = now();
        // LiteLLM gave up and went to the fallback: do not spend the CPU on an answer nobody reads
        if (job.signal?.aborted) throw new CancelledError();
        stats.busy = true;
        try {
          const found = await recognize(engine, job);
          const wanted = analysis.speakers || analysis.events;
          if (!wanted || !options.analyze) return { segments: found, speakers: [], events: [] };
          if (job.signal?.aborted) throw new CancelledError();
          try {
            return await options.analyze(job.file, found, analysis);
          } catch (error) {
            // Speakers and sounds are extras: the transcript still goes out, the failure is reported
            options.onAnalysisError?.(error);
            stats.lastError = { at: now(), message: `analysis: ${errorText(error)}` };
            return { segments: found, speakers: [], events: [] };
          }
        } finally {
          stats.busy = false;
        }
      });
      // The second pass (an LLM over the network) needs no CPU: it runs outside the queue
      // The LLM keeps every line's timing; the speaker labels are carried over by position
      const segments = refine
        ? (await refine(recognized.segments)).map((s, i) => ({
            ...s,
            ...(recognized.segments[i]?.speaker ? { speaker: recognized.segments[i].speaker } : {}),
          }))
        : recognized.segments;
      const audioSeconds = segments.at(-1)?.end ?? 0;
      const ms = now() - started;
      entry.audioSeconds += audioSeconds;
      entry.processingSeconds += ms / 1000;
      return {
        segments,
        speakers: recognized.speakers,
        events: recognized.events,
        model,
        audioSeconds,
        queuedMs: started - enqueued,
        ms,
      };
    } catch (error) {
      if (error instanceof CancelledError) {
        stats.cancelled += 1;
      } else {
        entry.failed += 1;
        stats.lastError = { at: now(), message: errorText(error) };
      }
      throw error;
    }
  }

  return {
    model: defaultModel,
    variants,
    models,
    resolve,
    run,
    stats: () => structuredClone(stats),
  };
}

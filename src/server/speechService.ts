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
 * HTTP and MCP over stdio all call `run()`, so they share one loaded model, one queue and
 * one set of counters (/health, /metrics, the `status` tool).
 */

export type SpeechSource = 'openai' | 'mcp';

export interface SpeechJob {
  file: string;
  /** Model the caller named: a variant (gigaam-precise) adds its second pass, anything else is the base model */
  model?: string;
  source: SpeechSource;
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
  /** The model that answered: the base model or the variant */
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
  model: string;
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

export interface SpeechServiceOptions {
  transcribe: SpeechTranscriber;
  /** Model id of the loaded recognizer, e.g. gigaam:v4 */
  model: string;
  /** Extra model names: a job naming one gets the same recognition plus that second pass */
  variants?: Record<string, SpeechRefiner>;
  analyze?: SpeechAnalyzer;
  /** The analysis failed (no model, no network); the job still answers with the transcript */
  onAnalysisError?: (error: unknown) => void;
  now?: () => number;
}

export interface SpeechService {
  readonly model: string;
  readonly variants: string[];
  /** The base model first, then the variants */
  readonly models: string[];
  run(job: SpeechJob): Promise<SpeechResult>;
  stats(): SpeechStats;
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

export function createSpeechService(options: SpeechServiceOptions): SpeechService {
  const now = options.now ?? Date.now;
  const refiners = options.variants ?? {};
  const variants = Object.keys(refiners);
  const stats: SpeechStats = {
    model: options.model,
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

  // Recognition is CPU-bound and shares one model: jobs run one at a time, in order
  let tail: Promise<unknown> = Promise.resolve();
  function exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  }

  async function recognize(job: SpeechJob): Promise<SpeechSegment[]> {
    const found: SpeechSegment[] = [];
    for await (const segment of options.transcribe(job.file)) {
      // Leaving the loop closes the generator, which stops ffmpeg
      if (job.signal?.aborted) throw new CancelledError();
      found.push(segment);
      job.onSegment?.(segment);
    }
    return found;
  }

  async function run(job: SpeechJob): Promise<SpeechResult> {
    const variant = variantName(job.model, variants);
    const model = variant ?? options.model;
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
          const found = await recognize(job);
          const wanted = job.analysis && (job.analysis.speakers || job.analysis.events);
          if (!wanted || !options.analyze) return { segments: found, speakers: [], events: [] };
          if (job.signal?.aborted) throw new CancelledError();
          try {
            return await options.analyze(job.file, found, job.analysis ?? {});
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
      const segments = variant
        ? (await refiners[variant](recognized.segments)).map((s, i) => ({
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
        stats.lastError = {
          at: now(),
          message: error instanceof Error ? error.message : String(error),
        };
      }
      throw error;
    }
  }

  return {
    model: options.model,
    variants,
    models: [options.model, ...variants],
    run,
    stats: () => structuredClone(stats),
  };
}

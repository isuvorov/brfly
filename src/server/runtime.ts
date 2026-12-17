import { isTransducerModel, resolveModelName } from '../models/registry.js';
import {
  type AudioAnalyzer,
  createAudioAnalyzer,
  ensureAnalyzerModels,
} from '../stt/audioAnalysis.js';
import { createGigaamRecognizer, ensureGigaamModels } from '../stt/gigaam.js';
import { createLlmRefiner, PRECISE_MODEL_SUFFIX, resolvePreciseConfig } from '../stt/llmCorrect.js';
import { loadVoices } from '../stt/voices.js';
import type { PreciseOptions, SpeechRefiner, SpeechSegment } from '../types.js';
import { logError } from './logger.js';
import { createSpeechService, type SpeechAnalyzer, type SpeechService } from './speechService.js';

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
  model: string;
  threads: number;
  modelsDir: string;
  /** Load the model on the first job instead of now: `brfly mcp` must answer the handshake at once */
  lazy?: boolean;
}

/**
 * The SpeechService a long-lived process runs: the model pulled if missing and loaded once,
 * plus `<family>-precise` (gigaam-precise) when an LLM is configured.
 */
export async function createServiceFromSetup(setup: ServiceSetup): Promise<SpeechService> {
  const entry = resolveModelName(setup.model);
  if (!isTransducerModel(entry)) {
    throw new Error(`brfly serves GigaAM and Parakeet models only, got ${entry.name}`);
  }

  const load = async () => {
    const paths = await ensureGigaamModels(setup.modelsDir, entry);
    return createGigaamRecognizer(paths, setup.threads);
  };
  let recognizer = setup.lazy ? undefined : load();
  async function* transcribe(file: string): AsyncGenerator<SpeechSegment> {
    recognizer ??= load();
    // A failed load (no network for the pull) is retried by the next job
    const loaded = await recognizer.catch((error) => {
      recognizer = undefined;
      throw error;
    });
    yield* loaded.transcribe(file);
  }
  if (recognizer) await recognizer;

  const precise = resolvePreciseConfig(setup);
  const variants: Record<string, SpeechRefiner> = {};
  if (precise) {
    variants[`${entry.name.split(':')[0]}${PRECISE_MODEL_SUFFIX}`] =
      await createLlmRefiner(precise);
  }
  return createSpeechService({
    transcribe,
    model: entry.name,
    variants,
    analyze: createLazyAnalyzer(setup.modelsDir, setup.threads),
    onAnalysisError: (error) =>
      logError('Speakers/sounds skipped, the transcript went out without them', error),
  });
}

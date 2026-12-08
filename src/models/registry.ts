import { join } from 'node:path';
import { SHERPA_MODELS_URL, VAD_MODEL_FILE, WHISPER_MODELS_URL } from '../config.js';
import type { GigaamModelPaths, ModelEntry } from '../types.js';

const GIGAAM_FILES = ['encoder.int8.onnx', 'decoder.onnx', 'joiner.onnx', 'tokens.txt'];

function gigaam(tag: string, dir: string, sizeBytes: number, description: string): ModelEntry {
  return {
    name: `gigaam:${tag}`,
    engine: 'gigaam',
    description,
    sizeBytes,
    url: `${SHERPA_MODELS_URL}/${dir}.tar.bz2`,
    path: dir,
    archive: true,
    files: GIGAAM_FILES,
    requires: ['silero-vad'],
  };
}

function whisper(tag: string, sizeBytes: number, description: string): ModelEntry {
  const file = `ggml-${tag}.bin`;
  return {
    name: `whisper:${tag}`,
    engine: 'whisper',
    description,
    sizeBytes,
    url: `${WHISPER_MODELS_URL}/${file}`,
    path: file,
    archive: false,
    files: [],
  };
}

/** Every model brfly knows how to pull. Sizes are download sizes. */
export const MODEL_CATALOG: readonly ModelEntry[] = [
  gigaam(
    'v4',
    'sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28',
    166999918,
    'GigaAM v4, Russian + English, punctuation',
  ),
  gigaam(
    'v3',
    'sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16',
    170197019,
    'GigaAM v3, Russian, punctuation',
  ),
  gigaam(
    'v2',
    'sherpa-onnx-nemo-transducer-giga-am-v2-russian-2025-04-19',
    172422327,
    'GigaAM v2, Russian, no punctuation',
  ),
  whisper('tiny', 77691713, 'Whisper tiny, any language'),
  whisper('base', 147951465, 'Whisper base, any language'),
  whisper('small', 487601967, 'Whisper small, any language'),
  whisper('medium', 1533763059, 'Whisper medium, any language'),
  whisper('large-v3', 3095033483, 'Whisper large-v3, any language, best quality'),
  whisper('large-v3-turbo', 1624555275, 'Whisper large-v3-turbo, any language, fast'),
  {
    name: 'silero-vad',
    engine: 'vad',
    description: 'Silero VAD, splits speech into phrases for GigaAM',
    sizeBytes: 643854,
    url: `${SHERPA_MODELS_URL}/${VAD_MODEL_FILE}`,
    path: VAD_MODEL_FILE,
    archive: false,
    files: [],
  },
];

/** Short names, like `llama3` → `llama3:latest` in ollama */
export const MODEL_ALIASES: Record<string, string> = {
  gigaam: 'gigaam:v4',
  whisper: 'whisper:large-v3',
  'whisper:large': 'whisper:large-v3',
  'whisper:turbo': 'whisper:large-v3-turbo',
  vad: 'silero-vad',
};

export const DEFAULT_SPEECH_MODEL = 'gigaam';

/**
 * Resolves a user-typed model name to a catalog entry:
 * exact name, alias, `name:latest`, or a bare whisper size (`tiny`, `large`).
 */
export function resolveModelName(
  input: string,
  catalog: readonly ModelEntry[] = MODEL_CATALOG,
): ModelEntry {
  const raw = input.trim().toLowerCase();
  const name = raw.endsWith(':latest') ? raw.slice(0, -':latest'.length) : raw;
  const candidates = [
    name,
    MODEL_ALIASES[name],
    `whisper:${name}`,
    MODEL_ALIASES[`whisper:${name}`],
  ];
  for (const candidate of candidates) {
    const entry = candidate && catalog.find((m) => m.name === candidate);
    if (entry) return entry;
  }
  const known = catalog.map((m) => m.name).join(', ');
  throw new Error(`Unknown model "${input}". Available: ${known}`);
}

/** Absolute path of a model (its directory for archives, its file otherwise) */
export function modelLocation(entry: ModelEntry, modelsDir: string): string {
  return join(modelsDir, entry.path);
}

/** Files that must exist for the model to count as installed */
export function modelRequiredFiles(entry: ModelEntry, modelsDir: string): string[] {
  const location = modelLocation(entry, modelsDir);
  return entry.archive ? entry.files.map((f) => join(location, f)) : [location];
}

export function getGigaamModelPaths(
  modelsDir: string,
  entry: ModelEntry = resolveModelName('gigaam'),
): GigaamModelPaths {
  const dir = modelLocation(entry, modelsDir);
  return {
    encoder: join(dir, 'encoder.int8.onnx'),
    decoder: join(dir, 'decoder.onnx'),
    joiner: join(dir, 'joiner.onnx'),
    tokens: join(dir, 'tokens.txt'),
    vad: join(modelsDir, VAD_MODEL_FILE),
  };
}

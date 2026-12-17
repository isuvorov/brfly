import { join } from 'node:path';
import {
  SHERPA_MODELS_URL,
  SHERPA_RELEASES_URL,
  SOUND_MODEL_DIR,
  SPEAKER_MODEL_FILE,
  VAD_MODEL_FILE,
  WHISPER_MODELS_URL,
  WHISPER_VAD_MODEL_FILE,
  WHISPER_VAD_MODELS_URL,
} from '../config.js';
import type { GigaamModelPaths, ModelEntry, TransducerFiles } from '../types.js';

const GIGAAM_FILES: TransducerFiles = {
  encoder: 'encoder.int8.onnx',
  decoder: 'decoder.onnx',
  joiner: 'joiner.onnx',
  tokens: 'tokens.txt',
  featureDim: 80,
};

const PARAKEET_FILES: TransducerFiles = {
  encoder: 'encoder.int8.onnx',
  decoder: 'decoder.int8.onnx',
  joiner: 'joiner.int8.onnx',
  tokens: 'tokens.txt',
  featureDim: 128,
};

/** A sherpa-onnx NeMo transducer archive, run on CPU behind Silero VAD */
function transducer(
  name: string,
  engine: 'gigaam' | 'parakeet',
  dir: string,
  sizeBytes: number,
  description: string,
  files: TransducerFiles,
): ModelEntry {
  return {
    name,
    engine,
    description,
    sizeBytes,
    url: `${SHERPA_MODELS_URL}/${dir}.tar.bz2`,
    path: dir,
    archive: true,
    files: [files.encoder, files.decoder, files.joiner, files.tokens],
    transducer: files,
    requires: ['silero-vad'],
  };
}

function gigaam(tag: string, dir: string, sizeBytes: number, description: string): ModelEntry {
  return transducer(`gigaam:${tag}`, 'gigaam', dir, sizeBytes, description, GIGAAM_FILES);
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
  transducer(
    'parakeet:v3',
    'parakeet',
    'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8',
    488251891,
    'NVIDIA Parakeet TDT 0.6B v3, 25 European languages incl. Russian, punctuation',
    PARAKEET_FILES,
  ),
  whisper('tiny', 77691713, 'Whisper tiny, any language'),
  whisper('base', 147951465, 'Whisper base, any language'),
  whisper('small', 487601967, 'Whisper small, any language'),
  whisper('medium', 1533763059, 'Whisper medium, any language'),
  whisper('large-v3', 3095033483, 'Whisper large-v3, any language, best quality'),
  whisper('large-v3-q5_0', 1081140203, 'Whisper large-v3, 5-bit quantized, any language'),
  whisper('large-v3-turbo', 1624555275, 'Whisper large-v3-turbo, any language, fast'),
  {
    name: 'speaker:campplus',
    engine: 'speaker',
    description: 'Voice fingerprints (3D-Speaker CAM++, zh+en, works for any language): who speaks',
    sizeBytes: 28281165,
    url: `${SHERPA_RELEASES_URL}/speaker-recongition-models/${SPEAKER_MODEL_FILE}`,
    path: SPEAKER_MODEL_FILE,
    archive: false,
    files: [],
  },
  {
    name: 'sound:ced-mini',
    engine: 'sound',
    description: 'Sound events (CED mini, 527 AudioSet classes): music, laughter, applause…',
    sizeBytes: 47658399,
    url: `${SHERPA_RELEASES_URL}/audio-tagging-models/${SOUND_MODEL_DIR}.tar.bz2`,
    path: SOUND_MODEL_DIR,
    archive: true,
    files: ['model.int8.onnx', 'class_labels_indices.csv'],
  },
  {
    name: 'silero-vad:ggml',
    engine: 'vad',
    description: 'Silero VAD for whisper-cli --vad (whisper skips silence)',
    sizeBytes: 885098,
    url: `${WHISPER_VAD_MODELS_URL}/${WHISPER_VAD_MODEL_FILE}`,
    path: WHISPER_VAD_MODEL_FILE,
    archive: false,
    files: [],
  },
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
  parakeet: 'parakeet:v3',
  speaker: 'speaker:campplus',
  sound: 'sound:ced-mini',
};

export const SPEAKER_MODEL = 'speaker:campplus';
export const SOUND_MODEL = 'sound:ced-mini';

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

/** Whether the model runs through sherpa-onnx with Silero VAD (GigaAM, Parakeet) */
export function isTransducerModel(entry: ModelEntry): boolean {
  return entry.transducer !== undefined;
}

/** File paths of a sherpa-onnx transducer model (GigaAM, Parakeet) and the VAD it runs behind */
export function getGigaamModelPaths(
  modelsDir: string,
  entry: ModelEntry = resolveModelName('gigaam'),
): GigaamModelPaths {
  if (!entry.transducer) throw new Error(`${entry.name} is not a GigaAM/Parakeet model`);
  const dir = modelLocation(entry, modelsDir);
  const files = entry.transducer;
  return {
    encoder: join(dir, files.encoder),
    decoder: join(dir, files.decoder),
    joiner: join(dir, files.joiner),
    tokens: join(dir, files.tokens),
    vad: join(modelsDir, VAD_MODEL_FILE),
    featureDim: files.featureDim,
  };
}

/**
 * The name a server lists a model under and LiteLLM sends: its alias when it has one
 * (gigaam:v4 → gigaam, parakeet:v3 → parakeet, whisper:large-v3 → whisper,
 * whisper:large-v3-turbo → whisper:turbo), otherwise its catalog name (gigaam:v3)
 */
export function servedName(entry: ModelEntry): string {
  const aliases = Object.entries(MODEL_ALIASES)
    .filter(([, target]) => target === entry.name)
    .map(([alias]) => alias)
    .sort((a, b) => a.length - b.length);
  return aliases[0] ?? entry.name;
}

/** Every other name a request may use for the model: the catalog name and the remaining aliases */
export function modelAliases(entry: ModelEntry): string[] {
  const served = servedName(entry);
  const names = [
    entry.name,
    ...Object.entries(MODEL_ALIASES)
      .filter(([, target]) => target === entry.name)
      .map(([alias]) => alias),
  ];
  return [...new Set(names)].filter((name) => name !== served);
}

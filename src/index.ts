// Public JS/TS API. The CLI lives in cli.ts — importing this module has no side effects.

export { generateBrief, rerenderBrief } from './brief/generateBrief.js';
export { generateIndex } from './brief/generateIndex.js';
export { convertToMp3 } from './media/convertToMp3.js';
export { extractFrames, getVideoDuration } from './media/extractFrames.js';
export {
  ensureWhisperModel,
  isModelInstalled,
  listInstalledModels,
  pullModel,
  removeModel,
} from './models/modelStore.js';
export {
  DEFAULT_SPEECH_MODEL,
  getGigaamModelPaths,
  MODEL_ALIASES,
  MODEL_CATALOG,
  resolveModelName,
} from './models/registry.js';
export { createMcpServer, type McpServerOptions } from './server/mcpServer.js';
export { renderMetrics } from './server/metrics.js';
export {
  createSpeechService,
  type ResolvedModel,
  resolveModel,
  type SpeechEngine,
  type SpeechJob,
  type SpeechResult,
  type SpeechService,
  type SpeechStats,
  UnknownModelError,
} from './server/speechService.js';
export {
  createTranscriptionHandler,
  type RunningTranscriptionServer,
  startTranscriptionServer,
} from './server/transcriptionServer.js';
export { detectLanguage } from './stt/detectLanguage.js';
export { formatSrt, formatVtt, segmentsToText } from './stt/format.js';
export { createGigaamRecognizer, ensureGigaamModels, transcribeWithGigaam } from './stt/gigaam.js';
export { deduplicateSrt, parseSrtToText, transcribeWithWhisper } from './stt/transcribe.js';
export type * from './types.js';

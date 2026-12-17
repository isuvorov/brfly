import type { SpeechService } from './server/speechService.js';
export interface SrtBlock {
  timecode: string;
  text: string;
}

export type BriefStyle = 'short' | 'keypoints' | 'structured' | 'meeting' | 'lecture';

export interface ProgressCallback {
  updateOutput(text: string): void;
}

export interface BriefOptions {
  style: BriefStyle;
  briefLang: string;
  ollamaModel: string;
  ollamaBaseUrl: string;
}

export interface TimestampedPoint {
  text: string;
  timestamp?: string;
}

export interface OutlineItem {
  heading: string;
  timestamp?: string;
  subpoints?: string[];
}

export interface DefinitionItem {
  term: string;
  definition: string;
}

export interface BriefData {
  title: string;
  summary: string;
  keyPoints?: Array<string | TimestampedPoint>;
  actionItems?: string[];
  tags?: string[];
  // Meeting style
  participants?: string[];
  decisions?: string[];
  followUps?: string[];
  // Lecture style
  outline?: OutlineItem[];
  definitions?: DefinitionItem[];
  meta: {
    style: BriefStyle;
    lang: string;
    ollamaModel: string;
    whisperModel: string;
    generatedAt: string;
    durationSeconds?: number;
    wordCount?: number;
    transcriptLength?: number;
  };
}

export interface GenerateBriefResult {
  jsonFile: string;
  mdFile: string;
  htmlFile: string;
  style: BriefStyle;
  ollamaModel: string;
  elapsed: number;
}

export interface SkippedResult {
  skipped: string;
}

export interface FileInfo {
  name: string;
  hasMov: boolean;
  hasMp3: boolean;
  hasTxt: boolean;
  hasBrief: boolean;
  actions: string[];
  needsProcessing: boolean;
}

export interface CliOptions {
  inputPath: string;
  outputDir?: string;
  model: string;
  modelPath?: string;
  language: string;
  threads?: number;
  frames: boolean;
  brief: boolean;
  briefStyle: BriefStyle;
  briefLang: string;
  ollamaModels: string;
  ollamaBaseUrl: string;
  verbose: boolean;
  force: boolean;
  rerender: boolean;
  retries: number;
}

export interface DetectLanguageResult {
  language: string;
  confidence: number;
  detectionModel: string;
  elapsed: number;
}

export interface ConvertResult {
  inputFile: string;
  outputFile: string;
  elapsed: number;
}

export interface SpriteSheetInfo {
  filePath: string;
  frameCount: number;
  thumbWidth: number;
  thumbHeight: number;
  cols: number;
  rows: number;
  duration: number;
}

export interface ExtractFramesResult {
  inputFile: string;
  frameFiles: string[];
  spriteSheet: SpriteSheetInfo | null;
  elapsed: number;
}

export interface TranscribeResult {
  mp3File: string;
  txtFile: string;
  srtFile: string;
  elapsed: number;
}

export interface TimingSummary {
  rawFiles: number;
  filesProcessed: number;
  model: string;
  ffmpegSeconds: number;
  whisperSeconds: number;
  ollamaSeconds: number;
  totalSeconds: number;
}

export type ModelEngine = 'gigaam' | 'parakeet' | 'whisper' | 'vad' | 'speaker' | 'sound';

/** File names inside a sherpa-onnx NeMo transducer archive */
export interface TransducerFiles {
  encoder: string;
  decoder: string;
  joiner: string;
  tokens: string;
  /** Mel bins the encoder expects: 80 for GigaAM, 128 for Parakeet */
  featureDim: number;
}

/** A model `brfly pull` can download, see src/registry.ts */
export interface ModelEntry {
  /** ollama-style `name:tag`, e.g. `gigaam:v4` */
  name: string;
  engine: ModelEngine;
  description: string;
  /** Download size */
  sizeBytes: number;
  url: string;
  /** Location inside the models dir: a directory for archives, a file otherwise */
  path: string;
  /** `.tar.bz2` whose top-level directory is `path` */
  archive: boolean;
  /** Files inside `path` that must exist (archives only) */
  files: string[];
  /** Models pulled along with this one */
  requires?: string[];
  /** Set for sherpa-onnx transducers (GigaAM, Parakeet) */
  transducer?: TransducerFiles;
}

export interface InstalledModel {
  entry: ModelEntry;
  location: string;
  sizeBytes: number;
  modifiedAt: Date;
  /** Found outside the brfly models dir (e.g. Homebrew whisper-cpp); `brfly rm` leaves it alone */
  external: boolean;
}

export interface QuickTextOptions extends PreciseOptions, AnalysisOptions {
  files: string[];
  /** GigaAM/Parakeet + an LLM pass over the transcript */
  precise: boolean;
  srt: boolean;
  model: string;
  modelPath?: string;
  language: string;
  threads: number;
  modelsDir: string;
}

export interface SpeechSegment {
  start: number;
  end: number;
  text: string;
  /** Who said it: `S1`, `S2`… or a name from the voice library; absent when one voice speaks */
  speaker?: string;
}

/** Something audible that is not speech: music, laughter, applause… */
export interface SoundEvent {
  start: number;
  end: number;
  /** Short lowercase label, e.g. `music` */
  label: string;
  /** The AudioSet class it came from, e.g. `Music` */
  source: string;
  score: number;
}

/** One voice in a recording, after clustering */
export interface SpeakerSummary {
  /** `S1`… or the matched name */
  label: string;
  seconds: number;
  /** Name from the voice library and how similar the voice was (cosine) */
  name?: string;
  similarity?: number;
}

/** What to find out besides the words */
export interface AnalysisOptions {
  /** Who speaks: true = count them automatically, a number = exactly that many, false = skip */
  speakers?: boolean | number;
  /** Music, laughter, applause… */
  events?: boolean;
}

export interface AnalysisResult {
  segments: SpeechSegment[];
  speakers: SpeakerSummary[];
  events: SoundEvent[];
}

/** A sherpa-onnx transducer (GigaAM or Parakeet) on disk, plus the Silero VAD */
export interface GigaamModelPaths {
  encoder: string;
  decoder: string;
  joiner: string;
  tokens: string;
  vad: string;
  /** Defaults to 80 (GigaAM) */
  featureDim?: number;
}

/** A GigaAM model loaded once and reused for many files (createGigaamRecognizer) */
export interface GigaamRecognizer {
  transcribe(inputFile: string): AsyncGenerator<SpeechSegment>;
}

/** Turns a media file on disk into recognized phrases; the server's only dependency on a model */
export type SpeechTranscriber = (
  inputFile: string,
  options?: SpeechTranscribeOptions,
) => AsyncIterable<SpeechSegment>;

export interface SpeechTranscribeOptions {
  /** Language hint; whisper uses it, GigaAM/Parakeet ignore it */
  language?: string;
  /** The caller went away: stop (whisper-cli is killed, GigaAM stops at the next phrase) */
  signal?: AbortSignal;
}

/** A second pass over recognized phrases, e.g. LLM correction for `gigaam-precise` */
export type SpeechRefiner = (segments: SpeechSegment[]) => Promise<SpeechSegment[]>;

/** One finished HTTP request (or MCP call) to `brfly serve`, as the log shows it */
export interface TranscriptionRequestLog {
  method: string;
  path: string;
  status: number;
  ms: number;
  /** Model that answered a transcription */
  model?: string;
  /** Uploaded file name and size, for transcription requests */
  file?: string;
  bytes?: number;
  /** Seconds of recognized speech (end of the last phrase) */
  audioSeconds?: number;
  /** Time spent waiting for the recognizer */
  queuedMs?: number;
  /** MCP method or tool name, and the tool's arguments */
  tool?: string;
  toolArgs?: Record<string, unknown>;
  error?: string;
  /** Uptime-monitor probes: answered, never logged */
  quiet?: boolean;
}

export interface TranscriptionServerOptions {
  /** One model, one queue, shared with MCP; built from transcribe/model/variants when absent */
  service?: SpeechService;
  transcribe?: SpeechTranscriber;
  /** Model id shown in /v1/models and /health; requests may name any model */
  model?: string;
  /** Extra model names: a request naming one gets the same recognition plus that second pass */
  variants?: Record<string, SpeechRefiner>;
  /** When set, requests need `Authorization: Bearer <apiKey>` (MCP also takes /mcp/auth/<apiKey>) */
  apiKey?: string;
  /** Largest accepted upload, bytes (OpenAI's limit is 25 MB) */
  maxBytes?: number;
  /** Models dir for the MCP `list_models` tool */
  modelsDir?: string;
  /** Serve MCP at /mcp (default true) */
  mcp?: boolean;
  /** Speakers / sound events for requests that do not say (form fields `speakers`, `events`) */
  analysis?: AnalysisOptions;
  /** Log files `/health` reports to a caller holding the key */
  logFiles?: string[];
  onRequest?: (entry: TranscriptionRequestLog) => void;
}

/** Where `--precise` sends the transcript for correction; see stt/llmCorrect.ts */
export interface PreciseOptions {
  llmUrl?: string;
  llmModel?: string;
  llmKey?: string;
  /** File with names and terms, one per line */
  dict?: string;
}

export interface ServeOptions extends PreciseOptions, AnalysisOptions {
  host: string;
  port: number;
  /** The default model */
  model: string;
  /** More models to serve (BRFLY_MODELS) */
  models?: string[];
  /** Pull a missing model on its first request (default true) */
  pull?: boolean;
  threads: number;
  modelsDir: string;
  apiKey?: string;
  maxMb: number;
}

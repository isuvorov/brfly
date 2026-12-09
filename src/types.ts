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

export type ModelEngine = 'gigaam' | 'whisper' | 'vad';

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
}

export interface InstalledModel {
  entry: ModelEntry;
  location: string;
  sizeBytes: number;
  modifiedAt: Date;
  /** Found outside the brfly models dir (e.g. Homebrew whisper-cpp); `brfly rm` leaves it alone */
  external: boolean;
}

export interface QuickTextOptions {
  files: string[];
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
}

export interface GigaamModelPaths {
  encoder: string;
  decoder: string;
  joiner: string;
  tokens: string;
  vad: string;
}

/** A GigaAM model loaded once and reused for many files (createGigaamRecognizer) */
export interface GigaamRecognizer {
  transcribe(inputFile: string): AsyncGenerator<SpeechSegment>;
}

/** Turns a media file on disk into recognized phrases; the server's only dependency on a model */
export type SpeechTranscriber = (inputFile: string) => AsyncIterable<SpeechSegment>;

/** One finished request to the transcription server, for logging */
export interface TranscriptionRequestLog {
  method: string;
  path: string;
  status: number;
  ms: number;
  /** Uploaded file name and size, for transcription requests */
  file?: string;
  bytes?: number;
  /** Seconds of recognized speech (end of the last phrase) */
  audioSeconds?: number;
  error?: string;
}

export interface TranscriptionServerOptions {
  transcribe: SpeechTranscriber;
  /** Model id shown in /v1/models and /health; requests may name any model */
  model: string;
  /** When set, requests need `Authorization: Bearer <apiKey>` */
  apiKey?: string;
  /** Largest accepted upload, bytes (OpenAI's limit is 25 MB) */
  maxBytes?: number;
  onRequest?: (entry: TranscriptionRequestLog) => void;
}

export interface ServeOptions {
  host: string;
  port: number;
  model: string;
  threads: number;
  modelsDir: string;
  apiKey?: string;
  maxMb: number;
}

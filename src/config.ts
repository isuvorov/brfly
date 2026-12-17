import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * brfly's own package.json, one or two levels up: every built file inlines this module, so it
 * may run from lib/ or lib/server/. A missing one must never be fatal.
 */
function readPackageJson(): { version?: string } {
  for (const up of ['..', '../..']) {
    try {
      const pkg = JSON.parse(
        readFileSync(resolve(import.meta.dirname, up, 'package.json'), 'utf-8'),
      );
      if (pkg.name === 'brfly') return pkg;
    } catch {}
  }
  return {};
}

export const APP_NAME = 'brfly';
export const APP_VERSION: string = readPackageJson().version ?? '0.0.0';

export const SUPPORTED_EXTENSIONS = ['.mov', '.mp3'] as const;

export const MODEL_ALIASES: Record<string, string> = {
  large: 'large-v3',
};

export const KNOWN_MODELS = ['tiny', 'base', 'small', 'medium', 'large-v3'] as const;

// Model storage follows the XDG base directory spec: models are persistent user data,
// so they live under $XDG_DATA_HOME (~/.local/share) next to other tools, never in ~/.cache.
export function resolveDataHome(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  return env.XDG_DATA_HOME || join(home, '.local', 'share');
}

export function resolveSpeechModelsDir(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  return env.BRFLY_MODELS_DIR || join(resolveDataHome(env, home), 'brfly', 'models');
}

export const DATA_HOME = resolveDataHome();
export const SPEECH_MODELS_DIR = resolveSpeechModelsDir();
// Pre-XDG location; models found here are moved to SPEECH_MODELS_DIR once
export const LEGACY_SPEECH_MODELS_DIR = join(homedir(), '.cache', 'brfly', 'models');

export const MODEL_SEARCH_DIRS = [
  SPEECH_MODELS_DIR,
  join(DATA_HOME, 'whisper-cpp'),
  '/opt/homebrew/share/whisper-cpp',
  // Handy (dictation app) keeps ggml whisper models here; whisper-cli reads them as is
  join(homedir(), 'Library', 'Application Support', 'com.pais.handy', 'models'),
];

export const DEFAULT_MODEL = process.env.WHISPER_MODEL || 'large';
export const DEFAULT_LANGUAGE = 'auto';
export const SRT_MONITOR_INTERVAL_MS = 500;

// Quick voice-to-text (`brfly t <file>`) settings
export const QUICK_TEXT_COMMANDS = ['t', 'text'] as const;

// `brfly serve`: OpenAI-compatible /v1/audio/transcriptions, e.g. behind LiteLLM
export const SERVE_COMMAND = 'serve';
export const DEFAULT_SERVE_HOST = process.env.BRFLY_HOST || '127.0.0.1';
export const DEFAULT_SERVE_PORT = Number(process.env.BRFLY_PORT) || 8765;
// OpenAI's upload limit for /v1/audio/transcriptions
export const DEFAULT_SERVE_MAX_MB = Number(process.env.BRFLY_MAX_MB) || 25;
export const MCP_COMMAND = 'mcp';
export const DAEMON_COMMAND = 'daemon';
export const LOGS_COMMAND = 'logs';
export const VOICES_COMMAND = 'voices';
export const SPEECH_SAMPLE_RATE = 16000;
export const SPEAKER_MODEL_FILE = '3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx';
export const SOUND_MODEL_DIR = 'sherpa-onnx-ced-mini-audio-tagging-2024-04-19';
export const SHERPA_RELEASES_URL = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';
export const SHERPA_MODELS_URL =
  'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models';
export const WHISPER_MODELS_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main';
export const VAD_MODEL_FILE = 'silero_vad.onnx';
export const WHISPER_VAD_MODELS_URL = 'https://huggingface.co/ggml-org/whisper-vad/resolve/main';
export const WHISPER_VAD_MODEL_FILE = 'ggml-silero-v5.1.2.bin';
// Longer phrases give the model more context, which noticeably improves punctuation
export const VAD_MIN_SILENCE_SECONDS = 1.0;
export const VAD_MAX_SPEECH_SECONDS = 20;
// Silero's default 0.5 drops quiet and far-mic speech: on Golos farfield WER went 34% → 14% at 0.25
export const VAD_THRESHOLD = 0.3;
// Files up to this long skip the VAD and are decoded in one piece
export const WHOLE_FILE_MAX_SECONDS = VAD_MAX_SPEECH_SECONDS;
// The unfinished sentence at a VAD cut is decoded again with the next piece; at most this much audio
export const MAX_CARRY_SECONDS = 8;
// A sentence without an end mark is printed in parts no longer than this
export const MAX_SENTENCE_SECONDS = 30;
// Plain-text paragraphs: a pause this long after a finished sentence starts a new paragraph…
export const SENTENCE_PARAGRAPH_PAUSE_SECONDS = 0.5;
// …and a pause this long always does
export const PARAGRAPH_PAUSE_SECONDS = 2;

// Language detection settings
export const DETECTION_MODELS = ['tiny', 'base', 'small'] as const;
export const DETECTION_CONFIDENCE_THRESHOLDS: Record<string, number> = {
  tiny: 0.8,
  base: 0.7,
  small: 0.0,
};

// Ollama / brief defaults
import type { BriefStyle } from './types.js';

export const BRIEF_TAG_CATEGORIES = [
  'planning',
  'review',
  'standup',
  'design',
  'demo',
  'retrospective',
  'interview',
  'onboarding',
  'brainstorm',
  'decision',
] as const;

export const DEFAULT_OLLAMA_BASE_URL =
  process.env.BRFLY_OLLAMA_BASE_URL || 'http://localhost:11434';
export const DEFAULT_OLLAMA_MODELS =
  process.env.BRFLY_OLLAMA_MODELS || 'gemma3:12b,qwen2.5:14b,llama3.1:8b';
export const DEFAULT_BRIEF_STYLE: BriefStyle = 'structured';
export const DEFAULT_BRIEF_LANG = 'ru';

export function parseOllamaModels(raw: string): string[] {
  return raw
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
}

export function ollamaModelSlug(model: string): string {
  return model.replace(/[:/]/g, '-');
}

export const BRIEF_PROMPTS: Record<BriefStyle, { system: string; user: string }> = {
  short: {
    system:
      'You are a professional note-taker who creates concise summaries. IMPORTANT: You MUST write ALL text values in {{lang}} language. Respond with ONLY valid JSON — no markdown, no explanations, no extra text.',
    user: `Summarize the following transcript in 2-4 sentences. Write ALL text in {{lang}}.

Respond with a JSON object exactly like this example:
{"title": "Weekly Team Sync on Product Launch", "summary": "The team discussed the upcoming product launch timeline and assigned key responsibilities. Marketing will prepare press materials by Friday, while engineering focuses on final bug fixes.", "tags": ["planning", "product-launch"]}

Rules:
- Title: 5-10 words, descriptive
- Summary: 2-4 sentences, covering the main topics
- Tags: 2-5 short lowercase topic tags. Prefer from: planning, review, standup, design, demo, retrospective, interview, onboarding, brainstorm, decision. Add free-form tags for specific topics.
- Only valid JSON, nothing else

Transcript:

{{transcript}}`,
  },
  keypoints: {
    system:
      'You are a professional note-taker who extracts key points from transcripts. IMPORTANT: You MUST write ALL text values in {{lang}} language. Respond with ONLY valid JSON — no markdown, no explanations, no extra text.',
    user: `Extract key points from the following transcript. Write ALL text in {{lang}}. When timestamps like [MM:SS] are present in the transcript, include them in key points.

Respond with a JSON object exactly like this example:
{"title": "Product Roadmap Discussion", "summary": "The team reviewed Q2 priorities and decided to focus on mobile optimization. Several key decisions were made regarding resource allocation and timeline adjustments.", "keyPoints": [{"text": "Mobile app redesign is top priority for Q2", "timestamp": "2:15"}, {"text": "Backend migration to be completed by end of March", "timestamp": "8:42"}, "Budget approved for two new hires"], "tags": ["planning", "roadmap", "review"]}

Rules:
- Title: 5-10 words, descriptive
- Summary: 2-4 sentences
- Key points: 3-8 items, each 1-2 sentences
- Key points can be strings or objects with "text" and optional "timestamp" (MM:SS format)
- Only include timestamps if they appear in the transcript
- Tags: 2-5 short lowercase topic tags. Prefer from: planning, review, standup, design, demo, retrospective, interview, onboarding, brainstorm, decision. Add free-form tags for specific topics.
- Only valid JSON, nothing else

Transcript:

{{transcript}}`,
  },
  structured: {
    system:
      'You are a professional note-taker who creates structured summaries. IMPORTANT: You MUST write ALL text values in {{lang}} language. Respond with ONLY valid JSON — no markdown, no explanations, no extra text.',
    user: `Create a structured summary of the following transcript. Write ALL text in {{lang}}. When timestamps like [MM:SS] are present in the transcript, include them in key points.

Respond with a JSON object exactly like this example:
{"title": "Sprint Planning for Release 2.5", "summary": "The team planned the next sprint focusing on performance improvements and bug fixes. Three critical issues were prioritized for immediate attention, including database optimization and authentication refactoring. The discussion also covered deployment strategy and monitoring requirements. Overall, the sprint scope was defined with clear ownership for each task.", "keyPoints": [{"text": "Database query optimization reduces load time by 40%", "timestamp": "3:20"}, {"text": "Authentication flow needs refactoring", "timestamp": "12:05"}, "Code review process to be streamlined"], "actionItems": ["Set up monitoring dashboard by Wednesday", "Review pull requests for auth module"], "tags": ["planning", "architecture", "performance"]}

Rules:
- Title: 5-10 words, descriptive
- Summary: 3-5 detailed paragraphs covering main topics discussed
- Key points: 5-12 items, each 1-2 sentences
- Key points can be strings or objects with "text" and optional "timestamp" (MM:SS format)
- Action items: list of concrete next steps (empty array if none)
- Tags: 2-5 short lowercase topic tags. Prefer from: planning, review, standup, design, demo, retrospective, interview, onboarding, brainstorm, decision. Add free-form tags for specific topics.
- Only valid JSON, nothing else

Transcript:

{{transcript}}`,
  },
  meeting: {
    system:
      'You are a professional meeting note-taker. IMPORTANT: You MUST write ALL text values in {{lang}} language. Respond with ONLY valid JSON — no markdown, no explanations, no extra text.',
    user: `Create meeting notes from the following transcript. Write ALL text in {{lang}}. When timestamps like [MM:SS] are present, include them in key points.

Respond with a JSON object exactly like this example:
{"title": "Design Review: New Dashboard UI", "summary": "The team reviewed the new dashboard design and agreed on the color scheme and layout. Several usability improvements were suggested, particularly around mobile responsiveness and accessibility. The discussion covered both technical implementation details and user experience considerations. Follow-up tasks were assigned to ensure the beta launch deadline is met.", "keyPoints": [{"text": "New sidebar navigation approved by all", "timestamp": "5:30"}, {"text": "Charts should support dark mode", "timestamp": "15:20"}], "participants": ["Alice", "Bob", "Carol"], "decisions": ["Use blue color scheme for primary actions", "Launch beta by March 15"], "actionItems": ["Alice to finalize mockups by Friday", "Bob to implement chart dark mode"], "followUps": ["Schedule user testing session next week", "Review analytics after beta launch"], "tags": ["design", "review", "dashboard"]}

Rules:
- Title: 5-10 words, descriptive
- Summary: 3-5 detailed paragraphs covering main topics discussed
- Key points: 5-12 items with optional timestamps
- Participants: list names mentioned or inferred from context (empty array if unknown)
- Decisions: concrete decisions made during the meeting
- Action items: tasks assigned with owners if mentioned
- Follow-ups: items to revisit later
- Tags: 2-5 short lowercase topic tags. Prefer from: planning, review, standup, design, demo, retrospective, interview, onboarding, brainstorm, decision. Add free-form tags for specific topics.
- Use empty arrays for any missing sections
- Only valid JSON, nothing else

Transcript:

{{transcript}}`,
  },
  lecture: {
    system:
      'You are a professional academic note-taker. IMPORTANT: You MUST write ALL text values in {{lang}} language. Respond with ONLY valid JSON — no markdown, no explanations, no extra text.',
    user: `Create structured lecture notes from the following transcript. Write ALL text in {{lang}}. When timestamps like [MM:SS] are present, include them.

Respond with a JSON object exactly like this example:
{"title": "Introduction to Machine Learning", "summary": "This lecture covered the fundamentals of machine learning, including supervised and unsupervised learning approaches, with practical examples. The instructor began with historical context and motivations behind ML development. Key algorithms for each learning type were demonstrated with real-world datasets. The session concluded with a discussion of common pitfalls and best practices for model evaluation.", "keyPoints": [{"text": "Machine learning is a subset of AI that learns from data", "timestamp": "1:00"}, {"text": "Three main types: supervised, unsupervised, and reinforcement learning", "timestamp": "8:30"}], "outline": [{"heading": "What is Machine Learning", "timestamp": "0:30", "subpoints": ["Definition and history", "Relationship to AI and deep learning"]}, {"heading": "Types of Learning", "timestamp": "8:00", "subpoints": ["Supervised learning with labeled data", "Unsupervised learning for pattern discovery"]}], "definitions": [{"term": "Supervised Learning", "definition": "A type of ML where the model is trained on labeled input-output pairs"}, {"term": "Overfitting", "definition": "When a model learns noise in training data and performs poorly on new data"}], "tags": ["lecture", "machine-learning", "onboarding"]}

Rules:
- Title: 5-10 words, descriptive
- Summary: 3-5 detailed paragraphs covering main topics discussed
- Key points: 5-12 items with optional timestamps
- Outline: hierarchical structure of the lecture with headings, optional timestamps, and subpoints
- Definitions: key terms and their definitions mentioned in the lecture
- Tags: 2-5 short lowercase topic tags. Prefer from: planning, review, standup, design, demo, retrospective, interview, onboarding, brainstorm, decision. Add free-form tags for specific topics.
- Use empty arrays for any missing sections
- Only valid JSON, nothing else

Transcript:

{{transcript}}`,
  },
};

export const CHUNK_SUMMARY_PROMPT = `You are summarizing part {{chunk_num}} of {{total_chunks}} of a transcript. Write a concise summary in {{lang}} (3-5 paragraphs). Preserve key facts, names, decisions, and any timestamps mentioned. Do NOT output JSON — just plain text.

Transcript chunk:

{{transcript}}`;

export const LANG_NAMES: Record<string, string> = {
  ru: 'Russian',
  en: 'English',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  it: 'Italian',
  pt: 'Portuguese',
  zh: 'Chinese',
  ja: 'Japanese',
  ko: 'Korean',
  ar: 'Arabic',
  hi: 'Hindi',
  tr: 'Turkish',
  pl: 'Polish',
  uk: 'Ukrainian',
};

export function getLangName(code: string): string {
  return LANG_NAMES[code] ?? code;
}

export function resolveModelAlias(model: string): string {
  return MODEL_ALIASES[model] ?? model;
}

export function getModelFileName(model: string): string {
  const resolved = resolveModelAlias(model);
  return `ggml-${resolved}.bin`;
}

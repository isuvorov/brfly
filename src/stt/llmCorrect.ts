import { readFile } from 'node:fs/promises';
import type { PreciseOptions, SpeechRefiner, SpeechSegment } from '../types.js';

/**
 * A second pass over a finished transcript: an LLM behind any OpenAI-compatible
 * chat API (LiteLLM, Ollama's /v1, OpenAI) fixes misheard words, names and terms.
 * Lines go in numbered and must come back numbered, so the timing of every
 * segment survives and SRT/VTT stay valid. A line the model drops keeps its original text.
 */
export interface LlmCorrectionOptions {
  /** OpenAI-compatible base URL, e.g. http://litellm:4000/v1 */
  baseUrl: string;
  apiKey?: string;
  model: string;
  /** Names and terms that occur in the recordings, spelled as they should be */
  dictionary?: readonly string[];
  /** Segments per request; neighbours give the model context */
  batchSize?: number;
  fetch?: typeof fetch;
}

export const DEFAULT_CORRECTION_BATCH = 40;

export function buildCorrectionMessages(
  lines: readonly string[],
  dictionary: readonly string[] = [],
): Array<{ role: 'system' | 'user'; content: string }> {
  const rules = [
    'You correct speech-recognition errors in a transcript of a Russian work meeting (English terms occur).',
    'You get numbered lines and return exactly the same numbers, one line each, as "N: text".',
    'Fix misheard words, names, product and technical terms, and punctuation.',
    'Write English product and tech names in Latin script as they are usually spelled (Claude, GPT, MCP).',
    'Do not rephrase, summarize, translate, add or drop words that were said, merge or split lines.',
    'If a line is fine, return it unchanged. Output only the numbered lines.',
  ];
  if (dictionary.length > 0) {
    rules.push(`Names and terms that occur, spelled correctly: ${dictionary.join(', ')}.`);
  }
  const numbered = lines.map((line, i) => `${i + 1}: ${line}`).join('\n');
  return [
    { role: 'system', content: rules.join('\n') },
    { role: 'user', content: numbered },
  ];
}

/** Corrected lines by number; missing or empty answers fall back to the original line */
export function parseCorrectionReply(reply: string, original: readonly string[]): string[] {
  const fixed = [...original];
  for (const raw of reply.split('\n')) {
    const match = /^\s*(\d+)\s*[:.)]\s?(.*)$/.exec(raw);
    if (!match) continue;
    const index = Number(match[1]) - 1;
    const text = match[2].trim();
    if (index >= 0 && index < fixed.length && text) fixed[index] = text;
  }
  return fixed;
}

/** Reads a dictionary file's contents: one term per line, `#` starts a comment */
export function parseDictionary(contents: string): string[] {
  return contents
    .split('\n')
    .map((line) => line.replace(/#.*/, '').trim())
    .filter(Boolean);
}

async function complete(
  messages: ReturnType<typeof buildCorrectionMessages>,
  opts: LlmCorrectionOptions,
): Promise<string> {
  const doFetch = opts.fetch ?? fetch;
  const url = `${opts.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const response = await doFetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}),
    },
    body: JSON.stringify({ model: opts.model, messages, temperature: 0 }),
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`LLM correction failed: ${response.status} ${body.slice(0, 300)}`);
  }
  const data = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return data.choices?.[0]?.message?.content ?? '';
}

/** Corrects segment texts in batches; timing is untouched */
export async function correctSegments(
  segments: readonly SpeechSegment[],
  opts: LlmCorrectionOptions,
): Promise<SpeechSegment[]> {
  const batchSize = Math.max(1, opts.batchSize ?? DEFAULT_CORRECTION_BATCH);
  const out: SpeechSegment[] = [];
  for (let i = 0; i < segments.length; i += batchSize) {
    const batch = segments.slice(i, i + batchSize);
    const lines = batch.map((s) => s.text);
    const reply = await complete(buildCorrectionMessages(lines, opts.dictionary), opts);
    const fixed = parseCorrectionReply(reply, lines);
    out.push(...batch.map((s, k) => ({ ...s, text: fixed[k] })));
  }
  return out;
}

export const PRECISE_MODEL_SUFFIX = '-precise';

/**
 * LLM settings for the precise tier from flags, falling back to env:
 * BRFLY_LLM_BASE_URL, BRFLY_LLM_MODEL, BRFLY_LLM_API_KEY, BRFLY_DICTIONARY (a file).
 * Returns undefined when no LLM is configured.
 */
export function resolvePreciseConfig(
  opts: PreciseOptions,
  env: Record<string, string | undefined> = process.env,
): { baseUrl: string; model: string; apiKey?: string; dict?: string } | undefined {
  const baseUrl = opts.llmUrl || env.BRFLY_LLM_BASE_URL;
  const model = opts.llmModel || env.BRFLY_LLM_MODEL;
  if (!baseUrl || !model) return undefined;
  return {
    baseUrl,
    model,
    apiKey: opts.llmKey || env.BRFLY_LLM_API_KEY || undefined,
    dict: opts.dict || env.BRFLY_DICTIONARY || undefined,
  };
}

export const PRECISE_SETUP_HINT =
  'the precise tier needs an OpenAI-compatible LLM: --llm-url (env BRFLY_LLM_BASE_URL, e.g. http://litellm:4000/v1) and --llm-model (env BRFLY_LLM_MODEL)';

/** The second pass of the precise tier, with the dictionary read once */
export async function createLlmRefiner(
  config: NonNullable<ReturnType<typeof resolvePreciseConfig>>,
): Promise<SpeechRefiner> {
  const dictionary = config.dict ? parseDictionary(await readFile(config.dict, 'utf-8')) : [];
  const options: LlmCorrectionOptions = {
    baseUrl: config.baseUrl,
    model: config.model,
    apiKey: config.apiKey,
    dictionary,
  };
  return (segments) => correctSegments(segments, options);
}

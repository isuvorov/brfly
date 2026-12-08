import { access, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { BRIEF_PROMPTS, CHUNK_SUMMARY_PROMPT, getLangName, ollamaModelSlug } from '../config.js';
import { parseSrtBlocks } from '../stt/transcribe.js';
import type {
  BriefData,
  BriefOptions,
  BriefStyle,
  GenerateBriefResult,
  ProgressCallback,
  SkippedResult,
  SpriteSheetInfo,
  SrtBlock,
} from '../types.js';
import { log } from '../utils/log.js';
import { elapsedSeconds } from '../utils/timing.js';
import { checkModelAvailable, checkOllamaAvailability, generateWithOllama } from './ollama.js';
import { renderBriefHtml, renderBriefMarkdown, srtTimecodeEndToSeconds } from './renderBrief.js';

const MAX_TRANSCRIPT_CHARS = 24000;
export const DEFAULT_MAX_PARSE_RETRIES = 2;
const CHUNK_SIZE_CHARS = 20000;

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export function cleanTranscript(text: string): string {
  return (
    text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      // Remove common whisper artifacts
      .filter((line) => !/^\[(?:MUSIC|BLANK_AUDIO)\]$/i.test(line))
      .filter((line) => !/^\((?:inaudible|неразборчиво)\)$/i.test(line))
      // Deduplicate consecutive identical lines
      .filter((line, i, arr) => i === 0 || line !== arr[i - 1])
      // Collapse multiple spaces
      .map((line) => line.replace(/\s{2,}/g, ' '))
      .join('\n')
  );
}

export function formatSrtForPrompt(srtBlocks: SrtBlock[]): string {
  return srtBlocks
    .map((block) => {
      const startPart = block.timecode.split('-->')[0].trim();
      const match = startPart.match(/(\d+):(\d+):(\d+)/);
      if (!match) return block.text;
      const h = parseInt(match[1], 10);
      const m = parseInt(match[2], 10);
      const s = parseInt(match[3], 10);
      const ts =
        h > 0
          ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
          : `${m}:${String(s).padStart(2, '0')}`;
      return `[${ts}] ${block.text}`;
    })
    .join('\n');
}

export function chunkTranscript(text: string, chunkSize: number = CHUNK_SIZE_CHARS): string[] {
  if (text.length <= chunkSize) return [text];

  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    const end = start + chunkSize;
    if (end >= text.length) {
      chunks.push(text.slice(start));
      break;
    }
    // Find the nearest line break before the limit
    const lineBreak = text.lastIndexOf('\n', end);
    if (lineBreak > start) {
      chunks.push(text.slice(start, lineBreak));
      start = lineBreak + 1;
    } else {
      // No line break found — hard cut
      chunks.push(text.slice(start, end));
      start = end;
    }
  }
  return chunks;
}

export function buildPrompt(
  style: BriefStyle,
  transcript: string,
  lang: string,
  customPrompt?: string,
): { system: string; user: string } {
  const template = BRIEF_PROMPTS[style];
  const langName = getLangName(lang);
  const cleaned = cleanTranscript(transcript);
  const truncated =
    cleaned.length > MAX_TRANSCRIPT_CHARS
      ? `${cleaned.slice(0, MAX_TRANSCRIPT_CHARS)}\n\n[...transcript truncated...]`
      : cleaned;

  const system = template.system.replaceAll('{{lang}}', langName);

  if (customPrompt) {
    return {
      system,
      user: customPrompt.replace('{{transcript}}', truncated),
    };
  }

  return {
    system,
    user: template.user.replaceAll('{{lang}}', langName).replace('{{transcript}}', truncated),
  };
}

export function repairJsonString(raw: string): string {
  let s = raw.trim();

  // Strip markdown code fences if present
  const fenceMatch = s.match(/```(?:json)?\s*\n?([\s\S]*?)\n?\s*```/);
  if (fenceMatch) {
    s = fenceMatch[1].trim();
  }

  // Extract JSON between first { and last }
  const firstBrace = s.indexOf('{');
  const lastBrace = s.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    s = s.slice(firstBrace, lastBrace + 1);
  }

  // Replace single quotes with double quotes (but not inside already double-quoted strings)
  // Only do this if there are no double quotes around keys/values (heuristic)
  if (!s.includes('"') && s.includes("'")) {
    s = s.replace(/'/g, '"');
  }

  // Remove trailing commas before } or ]
  s = s.replace(/,\s*([\]}])/g, '$1');

  return s;
}

function unwrapJson(obj: any): any {
  // If the object has no "title" but has exactly one key whose value is an object with "title", unwrap it
  if (obj && typeof obj === 'object' && !obj.title) {
    const keys = Object.keys(obj);
    if (keys.length === 1) {
      const inner = obj[keys[0]];
      if (inner && typeof inner === 'object' && inner.title) {
        return inner;
      }
    }
    // Also try common wrapper keys
    for (const key of [
      'meeting_summary',
      'brief',
      'result',
      'summary',
      'data',
      'output',
      'response',
      'lecture_summary',
      'lecture',
      'meeting',
    ]) {
      if (obj[key] && typeof obj[key] === 'object' && obj[key].title) {
        return obj[key];
      }
    }
  }
  return obj;
}

export function parseBriefJson(raw: string): {
  title: string;
  summary: string;
  keyPoints?: Array<string | { text: string; timestamp?: string }>;
  actionItems?: string[];
  tags?: string[];
  participants?: string[];
  decisions?: string[];
  followUps?: string[];
  outline?: Array<{ heading: string; timestamp?: string; subpoints?: string[] }>;
  definitions?: Array<{ term: string; definition: string }>;
} {
  const jsonStr = repairJsonString(raw);
  let parsed = JSON.parse(jsonStr);

  // Unwrap if model wrapped response in a container object
  parsed = unwrapJson(parsed);

  // Normalize snake_case and alternative keys from model output
  if (parsed.key_points && !parsed.keyPoints) {
    parsed.keyPoints = parsed.key_points;
  }
  if (parsed.action_items && !parsed.actionItems) {
    parsed.actionItems = parsed.action_items;
  }
  if (parsed.follow_ups && !parsed.followUps) {
    parsed.followUps = parsed.follow_ups;
  }
  // Some models use "topics" array with nested structure — flatten to keyPoints
  if (!parsed.keyPoints && Array.isArray(parsed.topics)) {
    parsed.keyPoints = parsed.topics.map((t: any) =>
      typeof t === 'string' ? t : t.topic || t.title || t.heading || JSON.stringify(t),
    );
  }

  // Normalize title: could be object with .text or .title
  if (parsed.title && typeof parsed.title === 'object') {
    parsed.title =
      parsed.title.text || parsed.title.title || parsed.title.name || JSON.stringify(parsed.title);
  }

  // Normalize summary: could be object, array, or alternative key
  if (parsed.summary && typeof parsed.summary === 'object') {
    if (typeof parsed.summary.text === 'string') {
      parsed.summary = parsed.summary.text;
    } else if (typeof parsed.summary.content === 'string') {
      parsed.summary = parsed.summary.content;
    } else if (typeof parsed.summary.description === 'string') {
      parsed.summary = parsed.summary.description;
    } else if (Array.isArray(parsed.summary)) {
      parsed.summary = parsed.summary.join('\n');
    } else {
      parsed.summary = JSON.stringify(parsed.summary);
    }
  }
  // Fallback to alternative keys if summary is missing/empty
  if (!parsed.summary || typeof parsed.summary !== 'string') {
    parsed.summary =
      parsed.description || parsed.overview || parsed.abstract || parsed.overall_goal;
  }
  // Last resort: use topics/keyPoints as summary
  if (!parsed.summary || typeof parsed.summary !== 'string') {
    const points = parsed.keyPoints || parsed.key_points || parsed.topics;
    if (Array.isArray(points) && points.length > 0) {
      parsed.summary = points
        .map((p: any) => (typeof p === 'string' ? p : p.topic || p.text || p.title || ''))
        .filter(Boolean)
        .join('; ');
    }
  }

  if (!parsed.title || typeof parsed.title !== 'string') {
    throw new Error(
      `Missing or invalid "title" field. Top-level keys: ${Object.keys(parsed).join(', ')}`,
    );
  }
  if (!parsed.summary || typeof parsed.summary !== 'string') {
    throw new Error(
      `Missing or invalid "summary" field. Top-level keys: ${Object.keys(parsed).join(', ')}, summary type: ${typeof parsed.summary}, value: ${JSON.stringify(parsed.summary)?.slice(0, 100)}`,
    );
  }
  if (parsed.keyPoints !== undefined && !Array.isArray(parsed.keyPoints)) {
    throw new Error('"keyPoints" must be an array');
  }
  if (parsed.actionItems !== undefined && !Array.isArray(parsed.actionItems)) {
    throw new Error('"actionItems" must be an array');
  }

  const result: ReturnType<typeof parseBriefJson> = {
    title: parsed.title,
    summary: parsed.summary,
    keyPoints: parsed.keyPoints,
    actionItems: parsed.actionItems,
  };

  // Tags
  if (Array.isArray(parsed.tags))
    result.tags = parsed.tags.map((t: any) => String(t).toLowerCase().trim()).filter(Boolean);

  // Meeting style fields
  if (Array.isArray(parsed.participants)) result.participants = parsed.participants;
  if (Array.isArray(parsed.decisions)) result.decisions = parsed.decisions;
  if (Array.isArray(parsed.followUps)) result.followUps = parsed.followUps;

  // Lecture style fields
  if (Array.isArray(parsed.outline)) result.outline = parsed.outline;
  if (Array.isArray(parsed.definitions)) result.definitions = parsed.definitions;

  return result;
}

export async function generateBrief(
  name: string,
  outputDir: string,
  whisperModel: string,
  opts: BriefOptions,
  frameFiles: string[],
  progress?: ProgressCallback,
  force?: boolean,
  spriteSheet?: SpriteSheetInfo | null,
  maxRetries?: number,
  rerender?: boolean,
): Promise<GenerateBriefResult | SkippedResult> {
  const slug = ollamaModelSlug(opts.ollamaModel);
  const jsonFile = join(outputDir, `${name}.${whisperModel}.${slug}.brief.json`);
  const mdFile = join(outputDir, `${name}.${whisperModel}.${slug}.brief.md`);
  const htmlFile = join(outputDir, `${name}.${whisperModel}.${slug}.brief.html`);

  if (!force && (await fileExists(jsonFile))) {
    // JSON exists but MD or HTML missing (or --rerender) → re-render only, no LLM call
    const mdMissing = !(await fileExists(mdFile));
    const htmlMissing = !(await fileExists(htmlFile));
    if (rerender || mdMissing || htmlMissing) {
      return rerenderBrief(jsonFile, outputDir, frameFiles, progress, spriteSheet);
    }
    if (progress) {
      progress.updateOutput('Brief exists, skipped');
    } else {
      log.debug(`  => Brief exists, skipped: ${basename(jsonFile)}`);
    }
    return { skipped: 'Brief already exists' };
  }

  const txtFile = join(outputDir, `${name}.${whisperModel}.txt`);
  if (!(await fileExists(txtFile))) {
    const msg = `Transcript not found: ${basename(txtFile)}`;
    if (progress) {
      progress.updateOutput(msg);
    } else {
      log.warn(`  => Brief skipped: ${msg}`);
    }
    return { skipped: msg };
  }

  const startMs = Date.now();
  log.debug(
    `  [${name}] Brief generation started: model=${opts.ollamaModel}, style=${opts.style}, lang=${opts.briefLang}, url=${opts.ollamaBaseUrl}`,
  );

  if (progress) progress.updateOutput('Checking Ollama...');
  log.debug(`  [${name}] Checking Ollama availability at ${opts.ollamaBaseUrl}...`);
  const availability = await checkOllamaAvailability(opts.ollamaBaseUrl);
  if (!availability.available) {
    const msg = `Ollama not available at ${opts.ollamaBaseUrl} (${availability.error})`;
    if (progress) {
      progress.updateOutput(msg);
    } else {
      log.warn(`  => Brief skipped: ${msg}. Install Ollama and run: ollama serve`);
    }
    return { skipped: msg };
  }

  log.debug(`  [${name}] Ollama OK. Checking model "${opts.ollamaModel}"...`);
  if (progress) progress.updateOutput('Checking model...');
  const modelReady = await checkModelAvailable(opts.ollamaBaseUrl, opts.ollamaModel);
  if (!modelReady) {
    const msg = `Model "${opts.ollamaModel}" not found on ${opts.ollamaBaseUrl}. Run: ollama pull ${opts.ollamaModel}`;
    if (progress) {
      progress.updateOutput(msg);
    } else {
      log.warn(`  => Brief skipped: ${msg}`);
    }
    return { skipped: msg };
  }

  try {
    log.debug(`  [${name}] Model OK. Loading transcript...`);
    if (progress) progress.updateOutput('Generating...');

    // Load SRT if available, fall back to TXT
    const srtFile = join(outputDir, `${name}.${whisperModel}.srt`);
    const srtExists = await fileExists(srtFile);
    const mp3File = join(outputDir, `${name}.mp3`);
    const mp3Exists = await fileExists(mp3File);

    let srtBlocks: SrtBlock[] = [];
    let transcript: string;
    let wordCount = 0;
    let durationSeconds: number | undefined;

    if (srtExists) {
      const srtContent = await readFile(srtFile, 'utf-8');
      srtBlocks = parseSrtBlocks(srtContent);
      transcript = formatSrtForPrompt(srtBlocks);
      log.debug(`  [${name}] Loaded SRT: ${srtBlocks.length} blocks`);
      // Compute duration from last SRT block end timecode
      if (srtBlocks.length > 0) {
        durationSeconds = Math.round(
          srtTimecodeEndToSeconds(srtBlocks[srtBlocks.length - 1].timecode),
        );
        log.debug(`  [${name}] Duration: ${durationSeconds}s`);
      }
    } else {
      transcript = await readFile(txtFile, 'utf-8');
      log.debug(`  [${name}] Loaded TXT (no SRT available)`);
    }

    wordCount = transcript.split(/\s+/).filter(Boolean).length;
    const transcriptLength = transcript.length;
    log.debug(`  [${name}] Transcript: ${wordCount} words, ${transcriptLength} chars`);

    // Chunking for long transcripts
    const chunks = chunkTranscript(transcript);
    let finalTranscript: string;

    if (chunks.length > 1) {
      if (progress) progress.updateOutput(`Summarizing ${chunks.length} chunks...`);
      log.debug(
        `  [${name}] Transcript split into ${chunks.length} chunks (chunk size: ${CHUNK_SIZE_CHARS} chars)`,
      );

      const summaries: string[] = [];
      for (let i = 0; i < chunks.length; i++) {
        log.debug(
          `  [${name}] Summarizing chunk ${i + 1}/${chunks.length} (${chunks[i].length} chars)...`,
        );
        if (progress) progress.updateOutput(`Chunk ${i + 1}/${chunks.length}...`);
        const chunkPrompt = CHUNK_SUMMARY_PROMPT.replaceAll('{{lang}}', getLangName(opts.briefLang))
          .replace('{{chunk_num}}', String(i + 1))
          .replace('{{total_chunks}}', String(chunks.length))
          .replace('{{transcript}}', chunks[i]);
        const chunkResult = await generateWithOllama(
          opts.ollamaBaseUrl,
          opts.ollamaModel,
          chunkPrompt,
          undefined,
          512,
        );
        const chunkMs = chunkResult.totalDuration ? Math.round(chunkResult.totalDuration / 1e6) : 0;
        log.debug(
          `  [${name}] Chunk ${i + 1} done: ${chunkResult.response.trim().length} chars, ${chunkMs}ms`,
        );
        summaries.push(chunkResult.response.trim());
      }
      finalTranscript = summaries.join('\n\n');
      log.debug(
        `  [${name}] All chunks summarized. Final transcript: ${finalTranscript.length} chars`,
      );
      if (progress) progress.updateOutput('Generating final brief...');
    } else {
      log.debug(`  [${name}] Single chunk, no splitting needed`);
      finalTranscript = transcript;
    }

    const { system, user } = buildPrompt(opts.style, finalTranscript, opts.briefLang);
    log.debug(`  [${name}] Prompt built: system=${system.length} chars, user=${user.length} chars`);

    // Retry loop for JSON parsing
    const retries = maxRetries ?? DEFAULT_MAX_PARSE_RETRIES;
    let parsed: ReturnType<typeof parseBriefJson> | null = null;
    let lastError: Error | null = null;

    log.debug(`  [${name}] Calling Ollama (retries: ${retries})...`);
    let lastRawResponse = '';
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt > 0) {
        log.debug(`  [${name}] Retry ${attempt}/${retries} for JSON parsing`);
        if (progress) progress.updateOutput(`Retry ${attempt}...`);
      }
      const result = await generateWithOllama(opts.ollamaBaseUrl, opts.ollamaModel, user, system);
      lastRawResponse = result.response;
      const ollamaMs = result.totalDuration ? Math.round(result.totalDuration / 1e6) : 0;
      log.debug(`  [${name}] Ollama response: ${result.response.length} chars, ${ollamaMs}ms`);
      try {
        parsed = parseBriefJson(result.response);
        log.debug(`  [${name}] JSON parsed OK: title="${parsed.title.slice(0, 60)}"`);
        break;
      } catch (err: any) {
        lastError = err;
        const preview = result.response.slice(0, 300).replace(/\n/g, '\\n');
        log.warn(
          `  [${name}] JSON parse attempt ${attempt + 1}/${retries + 1} failed: ${err.message}`,
        );
        log.warn(`  [${name}] Response preview: "${preview}"`);
      }
    }

    if (!parsed) {
      const preview = lastRawResponse.slice(0, 300).replace(/\n/g, '\\n');
      const msg = lastError?.message || 'Failed to parse brief JSON';
      throw new Error(`${msg} (retries: ${retries}, response: "${preview}")`);
    }

    const briefData: BriefData = {
      ...parsed,
      meta: {
        style: opts.style,
        lang: opts.briefLang,
        ollamaModel: opts.ollamaModel,
        whisperModel,
        generatedAt: new Date().toISOString(),
        durationSeconds,
        wordCount,
        transcriptLength,
      },
    };

    // Write brief.json
    await writeFile(jsonFile, JSON.stringify(briefData, null, 2), 'utf-8');
    log.debug(`  [${name}] Written: ${basename(jsonFile)}`);

    // Stage 2: Render MD and HTML from structured data
    const markdown = renderBriefMarkdown(
      briefData,
      frameFiles,
      srtExists ? srtFile : null,
      mp3Exists ? mp3File : null,
      srtBlocks,
      outputDir,
    );
    await writeFile(mdFile, markdown, 'utf-8');
    log.debug(`  [${name}] Written: ${basename(mdFile)}`);

    const html = renderBriefHtml(
      briefData,
      frameFiles,
      srtExists ? srtFile : null,
      mp3Exists ? mp3File : null,
      srtBlocks,
      outputDir,
      spriteSheet,
    );
    await writeFile(htmlFile, html, 'utf-8');
    log.debug(`  [${name}] Written: ${basename(htmlFile)}`);

    const elapsed = elapsedSeconds(startMs);
    log.debug(`  [${name}] Brief generated in ${elapsed}s`);

    return {
      jsonFile,
      mdFile,
      htmlFile,
      style: opts.style,
      ollamaModel: opts.ollamaModel,
      elapsed,
    };
  } catch (err: any) {
    const msg = `Generation failed: ${err.message || err}`;
    if (!progress) {
      log.warn(`  => ${msg}`);
    }
    return { skipped: msg };
  }
}

export async function rerenderBrief(
  jsonFile: string,
  outputDir: string,
  frameFiles: string[],
  progress?: ProgressCallback,
  spriteSheet?: SpriteSheetInfo | null,
): Promise<GenerateBriefResult | SkippedResult> {
  const startMs = Date.now();

  try {
    if (progress) progress.updateOutput('Re-rendering...');

    const raw = await readFile(jsonFile, 'utf-8');
    const briefData: BriefData = JSON.parse(raw);

    // Derive name/whisperModel/slug from the json filename pattern {name}.{whisperModel}.{slug}.brief.json
    const base = basename(jsonFile);
    const withoutExt = base.replace('.brief.json', '');
    const whisperModel = briefData.meta.whisperModel;
    const slug = ollamaModelSlug(briefData.meta.ollamaModel);
    const suffix = `.${whisperModel}.${slug}`;
    if (!withoutExt.endsWith(suffix)) {
      const msg = `Filename doesn't match metadata: ${base}`;
      log.warn(`  => Rerender skipped: ${msg}`);
      return { skipped: msg };
    }
    const name = withoutExt.slice(0, -suffix.length);

    const mdFile = jsonFile.replace('.brief.json', '.brief.md');
    const htmlFile = jsonFile.replace('.brief.json', '.brief.html');

    // Find SRT file and load blocks
    const srtFile = join(outputDir, `${name}.${whisperModel}.srt`);
    const srtExists = await fileExists(srtFile);
    const mp3File = join(outputDir, `${name}.mp3`);
    const mp3Exists = await fileExists(mp3File);

    let srtBlocks: Array<{ timecode: string; text: string }> = [];
    if (srtExists) {
      const srtContent = await readFile(srtFile, 'utf-8');
      srtBlocks = parseSrtBlocks(srtContent);
    }

    const markdown = renderBriefMarkdown(
      briefData,
      frameFiles,
      srtExists ? srtFile : null,
      mp3Exists ? mp3File : null,
      srtBlocks,
      outputDir,
    );
    await writeFile(mdFile, markdown, 'utf-8');

    const html = renderBriefHtml(
      briefData,
      frameFiles,
      srtExists ? srtFile : null,
      mp3Exists ? mp3File : null,
      srtBlocks,
      outputDir,
      spriteSheet,
    );
    await writeFile(htmlFile, html, 'utf-8');

    const elapsed = elapsedSeconds(startMs);
    if (!progress) {
      log.debug(`  => Brief re-rendered (${elapsed}s): ${basename(jsonFile)}`);
    }

    return {
      jsonFile,
      mdFile,
      htmlFile,
      style: briefData.meta.style,
      ollamaModel: briefData.meta.ollamaModel,
      elapsed,
    };
  } catch (err: any) {
    const msg = `Re-render failed: ${err.message || err}`;
    if (!progress) {
      log.warn(`  => ${msg}`);
    }
    return { skipped: msg };
  }
}

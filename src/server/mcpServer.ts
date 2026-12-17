import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { APP_NAME, APP_VERSION, DEFAULT_SERVE_MAX_MB } from '../config.js';
import { getVideoDuration } from '../media/extractFrames.js';
import { isModelInstalled } from '../models/modelStore.js';
import { MODEL_CATALOG } from '../models/registry.js';
import { formatSrt, formatVtt, segmentsToText } from '../stt/format.js';
import type { SoundEvent, SpeakerSummary, SpeechSegment } from '../types.js';
import { errorMessage } from './errors.js';
import type { SpeechResult, SpeechService } from './speechService.js';

/**
 * brfly's MCP tools — one set for stdio (`brfly mcp`) and for HTTP (`POST /mcp` of `brfly serve`).
 * They call the same SpeechService as the OpenAI endpoint, so a server process has one model,
 * one queue and one set of counters whichever way a request comes in.
 */

export interface McpServerOptions {
  service: SpeechService;
  modelsDir: string;
  /** Largest file a `url` may download, bytes */
  maxBytes?: number;
  /** Probe the duration for progress notifications; ffprobe by default */
  probeDuration?: (file: string) => Promise<number>;
  fetch?: typeof fetch;
  /** Every finished transcription, for the request log */
  onResult?: (result: SpeechResult) => void;
}

const FORMATS = ['text', 'srt', 'vtt', 'json'] as const;
type Format = (typeof FORMATS)[number];

const SAFE_EXTENSION = /^\.[a-z0-9]{1,8}$/i;

/** A local media file, `~` expanded. Never a URL: ffmpeg would happily fetch one */
export async function resolveLocalFile(path: string): Promise<string> {
  if (/^[a-z][a-z0-9+.-]*:/i.test(path)) {
    throw new Error(`"path" must be a file on this machine; pass a link as "url": ${path}`);
  }
  const full = resolve(path.replace(/^~(?=$|\/)/, homedir()));
  const info = await stat(full).catch(() => undefined);
  if (!info) throw new Error(`No such file: ${full}`);
  if (!info.isFile()) throw new Error(`Not a file: ${full}`);
  return full;
}

/** Downloads an http(s) link into `dir`, refusing anything over `maxBytes` */
export async function downloadToFile(
  url: string,
  dir: string,
  maxBytes: number,
  doFetch: typeof fetch = fetch,
): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Not a URL: ${url}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Only http(s) links can be downloaded, got ${parsed.protocol}`);
  }
  const response = await doFetch(parsed);
  if (!response.ok || !response.body) {
    throw new Error(`Download failed: ${response.status} ${response.statusText}`);
  }
  const declared = Number(response.headers.get('content-length'));
  if (declared > maxBytes) throw new Error(`The file is larger than ${maxBytes} bytes`);
  const ext = extname(parsed.pathname);
  const file = join(dir, `input${SAFE_EXTENSION.test(ext) ? ext : ''}`);
  let received = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      if (received > maxBytes) callback(new Error(`The file is larger than ${maxBytes} bytes`));
      else callback(null, chunk);
    },
  });
  await pipeline(
    Readable.fromWeb(response.body as unknown as import('node:stream/web').ReadableStream),
    limit,
    createWriteStream(file),
  );
  return file;
}

export function renderTranscript(
  format: Format,
  segments: SpeechSegment[],
  meta: {
    model: string;
    audioSeconds: number;
    speakers?: SpeakerSummary[];
    events?: SoundEvent[];
  },
): string {
  const events = meta.events ?? [];
  switch (format) {
    case 'srt':
      return formatSrt(segments, events);
    case 'vtt':
      return formatVtt(segments, events);
    case 'json':
      return JSON.stringify({
        model: meta.model,
        duration: meta.audioSeconds,
        text: segmentsToText(segments, events),
        speakers: meta.speakers ?? [],
        events,
        segments,
      });
    default:
      return segmentsToText(segments, events);
  }
}

type ToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
};

async function asTool(fn: () => Promise<string>): Promise<ToolResult> {
  try {
    return { content: [{ type: 'text', text: await fn() }] };
  } catch (error) {
    return { content: [{ type: 'text', text: `Error: ${errorMessage(error)}` }], isError: true };
  }
}

export function createMcpServer(options: McpServerOptions): McpServer {
  const { service } = options;
  const maxBytes = options.maxBytes ?? DEFAULT_SERVE_MAX_MB * 1024 * 1024;
  const probe = options.probeDuration ?? getVideoDuration;
  const isServed = (name: string) => {
    try {
      service.resolve(name);
      return true;
    } catch {
      return false;
    }
  };
  const server = new McpServer({ name: APP_NAME, version: APP_VERSION });

  server.registerTool(
    'transcribe',
    {
      title: 'Transcribe speech',
      description:
        'Speech to text for an audio or video file (Russian and English, with punctuation): ' +
        'voice messages, calls, meetings, hours long. Pass "path" for a file on the machine ' +
        `brfly runs on, or "url" for an http(s) link. Models: ${service.models.join(', ')}` +
        (service.variants.length
          ? ` — a "-precise" one also fixes names and terms with an LLM (slower)`
          : '') +
        '. Labels who speaks (S1, S2… or names of known voices) and marks music, laughter and other sounds. ' +
        'Returns plain text by default; "srt"/"vtt" keep the timing, "json" adds speakers and events.',
      inputSchema: {
        path: z.string().min(1).optional().describe('Local media file (any format ffmpeg reads)'),
        url: z.string().url().optional().describe('http(s) link to download instead of a path'),
        model: z
          .string()
          .optional()
          .describe(`One of: ${service.models.join(', ')}. Default ${service.model}`),
        format: z
          .enum(FORMATS)
          .optional()
          .describe('text (default), srt, vtt or json with segments'),
        speakers: z
          .union([z.boolean(), z.number().int().min(2).max(20)])
          .optional()
          .describe(
            'Who speaks (default true): turns are labeled S1, S2… or by name for voices in the library; a number fixes the count',
          ),
        events: z
          .boolean()
          .optional()
          .describe('Mark music, laughter, applause and other sounds (default true)'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (args, extra) =>
      asTool(async () => {
        if (Boolean(args.path) === Boolean(args.url)) {
          throw new Error('Pass exactly one of "path" or "url"');
        }
        // An unknown model is refused before a download
        service.resolve(args.model);
        const workDir = args.url ? await mkdtemp(join(tmpdir(), 'brfly-mcp-')) : undefined;
        try {
          const file = args.path
            ? await resolveLocalFile(args.path)
            : await downloadToFile(args.url ?? '', workDir ?? tmpdir(), maxBytes, options.fetch);

          // Progress keeps the client from timing out on an hour of audio
          const token = extra._meta?.progressToken;
          let onSegment: ((segment: SpeechSegment) => void) | undefined;
          if (token !== undefined) {
            const total = await probe(file).catch(() => undefined);
            onSegment = (segment) => {
              extra
                .sendNotification({
                  method: 'notifications/progress',
                  params: {
                    progressToken: token,
                    progress: Math.round(segment.end),
                    ...(total ? { total: Math.round(total) } : {}),
                    message: segment.text.slice(0, 80),
                  },
                })
                .catch(() => {});
            };
          }
          const result = await service.run({
            file,
            model: args.model,
            source: 'mcp',
            signal: extra.signal,
            onSegment,
            analysis: { speakers: args.speakers ?? true, events: args.events ?? true },
          });
          options.onResult?.(result);
          const text = renderTranscript(args.format ?? 'text', result.segments, result);
          return text || '(no speech recognized)';
        } finally {
          if (workDir) await rm(workDir, { recursive: true, force: true });
        }
      }),
  );

  server.registerTool(
    'list_models',
    {
      title: 'List speech models',
      description:
        'Speech models brfly knows: which one this server runs, which are installed, their sizes',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () =>
      asTool(async () => {
        const models = await Promise.all(
          MODEL_CATALOG.map(async (entry) => ({
            name: entry.name,
            engine: entry.engine,
            description: entry.description,
            sizeMb: Math.round(entry.sizeBytes / 1024 / 1024),
            installed: await isModelInstalled(entry, options.modelsDir),
            served: isServed(entry.name),
          })),
        );
        return JSON.stringify({ served: service.models, models });
      }),
  );

  server.registerTool(
    'status',
    {
      title: 'Server status',
      description:
        'Is the recognizer busy, how many jobs wait, how much audio was transcribed and how fast',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () => asTool(async () => JSON.stringify({ version: APP_VERSION, ...service.stats() })),
  );

  return server;
}

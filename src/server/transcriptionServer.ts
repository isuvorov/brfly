import { timingSafeEqual } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { parseFlag, parseSpeakers } from '../commands/analysisArgs.js';
import { APP_NAME, APP_VERSION, DEFAULT_SERVE_MAX_MB, SPEECH_MODELS_DIR } from '../config.js';
import { formatSrt, formatVtt, segmentsToText } from '../stt/format.js';
import type {
  AnalysisOptions,
  TranscriptionRequestLog,
  TranscriptionServerOptions,
} from '../types.js';
import { CancelledError, errorMessage } from './errors.js';
import { logError } from './logger.js';
import { describeMcpRequest, extractPathKey, handleMcpRequest, isMcpPath } from './mcpHttp.js';
import { countRequest, type HttpCounters, renderMetrics } from './metrics.js';
import {
  createSpeechService,
  type SpeechResult,
  type SpeechService,
  UnknownModelError,
} from './speechService.js';

/**
 * brfly's HTTP face. One process, one queue, the served models, several doors:
 *
 *   POST /v1/audio/transcriptions   OpenAI audio API (LiteLLM, the openai SDK, curl)
 *   GET  /v1/models                 every served model and variant (gigaam, gigaam-precise, parakeet, whisper)
 *   POST /mcp                       MCP over streamable HTTP; /mcp/auth/<key> for header-less clients
 *   GET  /health                    liveness + queue; pid and log files for a caller with the key
 *   GET  /__up/<anything>           uptime-monitor probe: answered, never logged
 *   GET  /metrics                   Prometheus counters: jobs, audio seconds, ×realtime, queue
 *
 * The handler works on Web Request/Response and gets a SpeechService, so tests run it without a model.
 */

const RESPONSE_FORMATS = ['json', 'text', 'srt', 'vtt', 'verbose_json'] as const;
type ResponseFormat = (typeof RESPONSE_FORMATS)[number];

const TRANSCRIPTION_PATHS = ['/v1/audio/transcriptions', '/audio/transcriptions'];
const MODELS_PATHS = ['/v1/models', '/models'];
export const PROBE_PREFIX = '/__up';

// Only an extension ffmpeg might want for probing goes into the temp file name
const SAFE_EXTENSION = /^\.[a-z0-9]{1,8}$/i;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly type = 'invalid_request_error',
    readonly code: string | null = null,
  ) {
    super(message);
  }
}

function toHttpError(error: unknown): unknown {
  return error instanceof UnknownModelError
    ? new HttpError(404, error.message, 'invalid_request_error', 'model_not_found')
    : error;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/** The OpenAI error shape, so clients show the message instead of a generic failure */
function errorResponse(error: HttpError): Response {
  return json(error.status, {
    error: {
      message: error.message,
      type: error.type,
      param: error.code === 'model_not_found' ? 'model' : null,
      code: error.code,
    },
  });
}

function text(body: string, contentType = 'text/plain'): Response {
  return new Response(body, { headers: { 'content-type': `${contentType}; charset=utf-8` } });
}

function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function bearer(request: Request): string {
  const header = request.headers.get('authorization') ?? '';
  return header.startsWith('Bearer ') ? header.slice(7) : '';
}

export function isProbePath(pathname: string): boolean {
  return pathname === PROBE_PREFIX || pathname.startsWith(`${PROBE_PREFIX}/`);
}

function formatResponse(
  format: ResponseFormat,
  result: Pick<SpeechResult, 'segments' | 'speakers' | 'events'>,
  language: string,
  analyzed: boolean,
): Response {
  const { segments, events } = result;
  const transcript = segmentsToText(segments, events);
  // Extra fields only when asked for: plain OpenAI clients get exactly the OpenAI shape
  const extra = analyzed ? { speakers: result.speakers, events } : {};
  switch (format) {
    case 'text':
      return text(`${transcript}\n`);
    case 'srt':
      return text(formatSrt(segments, events));
    case 'vtt':
      return text(formatVtt(segments, events), 'text/vtt');
    case 'verbose_json':
      return json(200, {
        task: 'transcribe',
        language,
        duration: segments.at(-1)?.end ?? 0,
        text: transcript,
        segments: segments.map((segment, id) => ({ id, ...segment })),
        ...extra,
      });
    default:
      return json(200, { text: transcript, ...extra });
  }
}

/** The route a request counts under in /metrics: fixed names, never a key or a file name */
function metricsRoute(pathname: string): string {
  if (TRANSCRIPTION_PATHS.includes(pathname)) return 'transcriptions';
  if (MODELS_PATHS.includes(pathname)) return 'models';
  if (isMcpPath(pathname)) return 'mcp';
  if (isProbePath(pathname)) return 'probe';
  if (['/health', '/metrics', '/'].includes(pathname)) return pathname;
  return 'other';
}

function resolveService(options: TranscriptionServerOptions): SpeechService {
  if (options.service) return options.service;
  if (!options.transcribe || !options.model) {
    throw new Error('createTranscriptionHandler needs a service, or transcribe and model');
  }
  return createSpeechService({
    transcribe: options.transcribe,
    model: options.model,
    variants: options.variants,
  });
}

export function createTranscriptionHandler(
  options: TranscriptionServerOptions,
): (request: Request) => Promise<Response> {
  const maxBytes = options.maxBytes ?? DEFAULT_SERVE_MAX_MB * 1024 * 1024;
  const service = resolveService(options);
  const http: HttpCounters = { requests: {} };
  const mcpOptions = {
    service,
    maxBytes,
    modelsDir: options.modelsDir ?? SPEECH_MODELS_DIR,
  };

  const isAuthorized = (request: Request) =>
    !options.apiKey || sameSecret(bearer(request), options.apiKey);

  async function transcribe(request: Request, entry: TranscriptionRequestLog): Promise<Response> {
    const declared = Number(request.headers.get('content-length'));
    if (declared > maxBytes) throw new HttpError(413, `File is larger than ${maxBytes} bytes`);

    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      throw new HttpError(400, 'Expected a multipart/form-data body with a "file" field');
    }
    const file = form.get('file');
    if (!(file instanceof Blob)) throw new HttpError(400, 'Missing "file" field');
    const name = file instanceof File && file.name ? file.name : 'audio';
    entry.file = name;
    entry.bytes = file.size;
    if (file.size === 0) throw new HttpError(400, 'The uploaded file is empty');
    if (file.size > maxBytes) throw new HttpError(413, `File is larger than ${maxBytes} bytes`);

    const format = String(form.get('response_format') ?? 'json') as ResponseFormat;
    if (!RESPONSE_FORMATS.includes(format)) {
      throw new HttpError(400, `response_format must be one of: ${RESPONSE_FORMATS.join(', ')}`);
    }
    const requestedLanguage = String(form.get('language') ?? '').trim();
    const language = requestedLanguage || 'ru';
    // A model this server does not serve is refused before the upload is even saved: LiteLLM
    // goes to its fallback on the 404 instead of getting the default model's answer
    const model = String(form.get('model') ?? '');
    try {
      service.resolve(model);
    } catch (error) {
      throw toHttpError(error);
    }

    const workDir = await mkdtemp(join(tmpdir(), 'brfly-serve-'));
    try {
      const ext = extname(name);
      const inputFile = join(workDir, `input${SAFE_EXTENSION.test(ext) ? ext : ''}`);
      await writeFile(inputFile, new Uint8Array(await file.arrayBuffer()));
      let analysis: AnalysisOptions;
      try {
        analysis = {
          speakers: parseSpeakers(
            form.get('speakers') ?? undefined,
            options.analysis?.speakers ?? false,
          ),
          events: parseFlag(form.get('events') ?? undefined, options.analysis?.events ?? false),
        };
      } catch (error) {
        throw new HttpError(400, errorMessage(error));
      }
      const result = await service.run({
        file: inputFile,
        model,
        source: 'openai',
        language: requestedLanguage || undefined,
        signal: request.signal,
        analysis,
      });
      entry.model = result.model;
      entry.audioSeconds = result.audioSeconds;
      entry.queuedMs = result.queuedMs;
      return formatResponse(
        format,
        result,
        language,
        Boolean(analysis.speakers || analysis.events),
      );
    } catch (error) {
      if (error instanceof CancelledError) {
        // Nobody reads this answer; 499 is nginx's "client closed request"
        throw new HttpError(499, error.message, 'cancelled');
      }
      // An upload ffmpeg cannot read is the client's problem, not the server's
      if (errorMessage(error).startsWith('ffmpeg failed to decode')) {
        throw new HttpError(400, 'Could not decode the audio file');
      }
      throw error;
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }

  function health(request: Request): Response {
    const stats = service.stats();
    return json(200, {
      status: 'ok',
      app: APP_NAME,
      version: APP_VERSION,
      model: service.model,
      models: service.models,
      ...(service.variants.length ? { variants: service.variants } : {}),
      busy: stats.busy,
      queued: stats.queued,
      uptime: Math.round((Date.now() - stats.startedAt) / 1000),
      // A second `serve` run uses these to attach; an anonymous probe learns only "alive"
      ...(options.apiKey && !isAuthorized(request)
        ? {}
        : { pid: process.pid, ...(options.logFiles ? { logs: options.logFiles } : {}) }),
    });
  }

  /** Per request: the log entry, and `defer()` for an answer that is done only when its stream ends */
  interface RequestContext {
    entry: TranscriptionRequestLog;
    defer(): () => void;
  }

  async function route(request: Request, ctx: RequestContext): Promise<Response> {
    const { entry } = ctx;
    const { pathname } = new URL(request.url);
    const { method } = request;
    const readOnly = method === 'GET' || method === 'HEAD';
    const empty = (status = 200) => new Response(null, { status });

    // ── Open: probes and monitoring ──
    // Monitors, LiteLLM and `brfly daemon` poll these all day: answered, counted, never logged
    if (pathname === '/health' && readOnly) {
      entry.quiet = true;
      return method === 'HEAD' ? empty() : health(request);
    }
    if (isProbePath(pathname) && readOnly) {
      entry.quiet = true;
      return method === 'HEAD' ? empty() : json(200, { status: 'ok', app: APP_NAME });
    }
    if (pathname === '/metrics' && method === 'GET') {
      entry.quiet = true;
      return text(
        renderMetrics(service.stats(), http, { version: APP_VERSION }),
        'text/plain; version=0.0.4',
      );
    }
    if (pathname === '/' && method === 'GET') {
      return json(200, {
        app: APP_NAME,
        version: APP_VERSION,
        models: service.models,
        endpoints: {
          openai: '/v1/audio/transcriptions',
          models: '/v1/models',
          ...(options.mcp === false ? {} : { mcp: '/mcp' }),
          health: '/health',
          metrics: '/metrics',
        },
      });
    }

    // ── MCP: Bearer header, or the key in the path for clients that cannot send one ──
    if (options.mcp !== false && isMcpPath(pathname)) {
      if (method === 'OPTIONS') return handleMcpRequest(request, mcpOptions);
      Object.assign(entry, await describeMcpRequest(request));
      const pathKey = extractPathKey(pathname);
      const allowed =
        !options.apiKey ||
        (pathKey !== null ? sameSecret(pathKey, options.apiKey) : isAuthorized(request));
      if (!allowed) throw new HttpError(401, 'Invalid API key', 'authentication_error');
      const done = ctx.defer();
      return handleMcpRequest(
        request,
        {
          ...mcpOptions,
          onResult: (result) => {
            entry.model = result.model;
            entry.audioSeconds = result.audioSeconds;
            entry.queuedMs = result.queuedMs;
          },
        },
        ({ toolError }) => {
          if (toolError) entry.error = toolError;
          done();
        },
      );
    }

    if (!isAuthorized(request)) {
      throw new HttpError(401, 'Invalid API key', 'authentication_error');
    }
    if (MODELS_PATHS.includes(pathname)) {
      if (method !== 'GET') throw new HttpError(405, 'Use GET');
      return json(200, {
        object: 'list',
        data: service.models.map((id) => ({
          id,
          object: 'model',
          created: 0,
          owned_by: APP_NAME,
        })),
      });
    }
    if (TRANSCRIPTION_PATHS.includes(pathname)) {
      if (method !== 'POST') throw new HttpError(405, 'Use POST');
      return transcribe(request, entry);
    }
    throw new HttpError(404, `Unknown endpoint: ${method} ${pathname}`);
  }

  return async (request) => {
    const started = Date.now();
    const { pathname } = new URL(request.url);
    const entry: TranscriptionRequestLog = {
      method: request.method,
      path: pathname,
      status: 200,
      ms: 0,
    };
    // The line is written once the route returned and every deferred stream has ended
    let waiting = 1;
    const done = () => {
      waiting -= 1;
      if (waiting > 0) return;
      entry.ms = Date.now() - started;
      countRequest(http, metricsRoute(pathname), entry.status);
      options.onRequest?.(entry);
    };
    const ctx: RequestContext = {
      entry,
      defer: () => {
        waiting += 1;
        let called = false;
        return () => {
          if (called) return;
          called = true;
          done();
        };
      },
    };
    let response: Response;
    try {
      response = await route(request, ctx);
    } catch (error) {
      if (error instanceof HttpError) {
        response = errorResponse(error);
        entry.error = error.message;
      } else {
        entry.error = errorMessage(error);
        logError(`${request.method} ${pathname} failed`, error);
        response = errorResponse(new HttpError(500, 'Transcription failed', 'server_error'));
      }
    }
    entry.status = response.status;
    done();
    return response;
  };
}

/** A Web Request over a node request; its signal fires when the client goes away first */
function toWebRequest(req: IncomingMessage, signal: AbortSignal): Request {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) for (const item of value) headers.append(key, item);
    else if (value !== undefined) headers.set(key, value);
  }
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  return new Request(`http://${req.headers.host ?? 'localhost'}${req.url ?? '/'}`, {
    method: req.method,
    headers,
    signal,
    body: hasBody ? (Readable.toWeb(req) as unknown as BodyInit) : undefined,
    // Required by Node for a streamed request body
    duplex: 'half',
  } as RequestInit);
}

export interface RunningTranscriptionServer {
  url: string;
  close(): Promise<void>;
}

/** Uploading an hour of audio over a slow link takes a while; anything beyond this is stuck */
const UPLOAD_TIMEOUT_MS = 15 * 60 * 1000;

/** node:http rather than Bun.serve: the published CLI runs under node */
export async function startTranscriptionServer(
  options: TranscriptionServerOptions & { host: string; port: number },
): Promise<RunningTranscriptionServer> {
  const handle = createTranscriptionHandler(options);
  const server = createServer({ requestTimeout: UPLOAD_TIMEOUT_MS }, async (req, res) => {
    const abort = new AbortController();
    // `close` before the answer is written = the client (or LiteLLM's timeout) gave up
    res.on('close', () => {
      if (!res.writableFinished) abort.abort();
    });
    res.on('error', () => {});
    try {
      const response = await handle(toWebRequest(req, abort.signal));
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (!response.body) {
        res.end();
        return;
      }
      // Streamed, not buffered: MCP answers over SSE and sends progress while it works
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        if (abort.signal.aborted) break;
        res.write(chunk);
      }
      res.end();
    } catch (error) {
      if (!abort.signal.aborted) logError('Response failed', error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  server.on('clientError', (_error, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, resolve);
  });
  const { port } = server.address() as AddressInfo;
  const host = options.host.includes(':') ? `[${options.host}]` : options.host;
  return {
    url: `http://${host}:${port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

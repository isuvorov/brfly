import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { DEFAULT_SERVE_MAX_MB } from '../config.js';
import { formatSrt, formatVtt, segmentsToText } from '../stt/format.js';
import type { SpeechSegment, TranscriptionRequestLog, TranscriptionServerOptions } from '../types.js';

/**
 * OpenAI-compatible speech-to-text over HTTP, so anything that speaks the OpenAI
 * audio API — LiteLLM, the openai SDK, curl — can use a local model:
 *
 *   POST /v1/audio/transcriptions   multipart: file, model, [response_format, language]
 *   GET  /v1/models                 the served model
 *   GET  /health
 *
 * The handler works on Web Request/Response and knows nothing about the model:
 * it gets a SpeechTranscriber, so tests run it without one.
 */

const RESPONSE_FORMATS = ['json', 'text', 'srt', 'vtt', 'verbose_json'] as const;
type ResponseFormat = (typeof RESPONSE_FORMATS)[number];

const TRANSCRIPTION_PATHS = ['/v1/audio/transcriptions', '/audio/transcriptions'];
const MODELS_PATHS = ['/v1/models', '/models'];

// Only an extension ffmpeg might want for probing goes into the temp file name
const SAFE_EXTENSION = /^\.[a-z0-9]{1,8}$/i;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly type = 'invalid_request_error',
  ) {
    super(message);
  }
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
    error: { message: error.message, type: error.type, param: null, code: null },
  });
}

function text(body: string, contentType = 'text/plain'): Response {
  return new Response(body, { headers: { 'content-type': `${contentType}; charset=utf-8` } });
}

function isAuthorized(request: Request, apiKey: string | undefined): boolean {
  if (!apiKey) return true;
  return request.headers.get('authorization') === `Bearer ${apiKey}`;
}

/** Recognition is CPU-bound and shares one model: requests run one at a time, in order */
function createQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  };
}

function formatResponse(
  format: ResponseFormat,
  segments: SpeechSegment[],
  language: string,
): Response {
  const transcript = segmentsToText(segments);
  switch (format) {
    case 'text':
      return text(`${transcript}\n`);
    case 'srt':
      return text(formatSrt(segments));
    case 'vtt':
      return text(formatVtt(segments), 'text/vtt');
    case 'verbose_json':
      return json(200, {
        task: 'transcribe',
        language,
        duration: segments.at(-1)?.end ?? 0,
        text: transcript,
        segments: segments.map((segment, id) => ({ id, ...segment })),
      });
    default:
      return json(200, { text: transcript });
  }
}

export function createTranscriptionHandler(
  options: TranscriptionServerOptions,
): (request: Request) => Promise<Response> {
  const maxBytes = options.maxBytes ?? DEFAULT_SERVE_MAX_MB * 1024 * 1024;
  const exclusive = createQueue();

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
    if (!(file instanceof Blob)) throw new HttpError(400, 'Missing "file" field', 'invalid_request_error');
    const name = file instanceof File && file.name ? file.name : 'audio';
    entry.file = name;
    entry.bytes = file.size;
    if (file.size === 0) throw new HttpError(400, 'The uploaded file is empty');
    if (file.size > maxBytes) throw new HttpError(413, `File is larger than ${maxBytes} bytes`);

    const format = String(form.get('response_format') ?? 'json') as ResponseFormat;
    if (!RESPONSE_FORMATS.includes(format)) {
      throw new HttpError(400, `response_format must be one of: ${RESPONSE_FORMATS.join(', ')}`);
    }
    const language = String(form.get('language') ?? '') || 'ru';

    const workDir = await mkdtemp(join(tmpdir(), 'brfly-serve-'));
    try {
      const ext = extname(name);
      const inputFile = join(workDir, `input${SAFE_EXTENSION.test(ext) ? ext : ''}`);
      await writeFile(inputFile, new Uint8Array(await file.arrayBuffer()));
      const segments = await exclusive(async () => {
        const found: SpeechSegment[] = [];
        for await (const segment of options.transcribe(inputFile)) found.push(segment);
        return found;
      });
      entry.audioSeconds = segments.at(-1)?.end ?? 0;
      return formatResponse(format, segments, language);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // An upload ffmpeg cannot read is the client's problem, not the server's
      if (message.startsWith('ffmpeg failed to decode')) {
        throw new HttpError(400, 'Could not decode the audio file');
      }
      throw error;
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }

  async function route(request: Request, entry: TranscriptionRequestLog): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (request.method === 'GET' && pathname === '/health') {
      return json(200, { status: 'ok', model: options.model });
    }
    if (!isAuthorized(request, options.apiKey)) {
      throw new HttpError(401, 'Invalid API key', 'authentication_error');
    }
    if (MODELS_PATHS.includes(pathname)) {
      if (request.method !== 'GET') throw new HttpError(405, 'Use GET');
      return json(200, {
        object: 'list',
        data: [{ id: options.model, object: 'model', created: 0, owned_by: 'brfly' }],
      });
    }
    if (TRANSCRIPTION_PATHS.includes(pathname)) {
      if (request.method !== 'POST') throw new HttpError(405, 'Use POST');
      return transcribe(request, entry);
    }
    throw new HttpError(404, `Unknown endpoint: ${request.method} ${pathname}`);
  }

  return async (request) => {
    const started = Date.now();
    const entry: TranscriptionRequestLog = {
      method: request.method,
      path: new URL(request.url).pathname,
      status: 200,
      ms: 0,
    };
    let response: Response;
    try {
      response = await route(request, entry);
    } catch (error) {
      if (error instanceof HttpError) {
        response = errorResponse(error);
        entry.error = error.message;
      } else {
        entry.error = error instanceof Error ? error.message : String(error);
        response = errorResponse(new HttpError(500, 'Transcription failed', 'server_error'));
      }
    }
    entry.status = response.status;
    entry.ms = Date.now() - started;
    options.onRequest?.(entry);
    return response;
  };
}

function toWebRequest(req: IncomingMessage): Request {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) for (const item of value) headers.append(key, item);
    else if (value !== undefined) headers.set(key, value);
  }
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  return new Request(`http://${req.headers.host ?? 'localhost'}${req.url ?? '/'}`, {
    method: req.method,
    headers,
    body: hasBody ? (Readable.toWeb(req) as unknown as BodyInit) : undefined,
    // Required by Node for a streamed request body
    duplex: 'half',
  } as RequestInit);
}

export interface RunningTranscriptionServer {
  url: string;
  close(): Promise<void>;
}

/** node:http rather than Bun.serve: the published CLI runs under node */
export async function startTranscriptionServer(
  options: TranscriptionServerOptions & { host: string; port: number },
): Promise<RunningTranscriptionServer> {
  const handle = createTranscriptionHandler(options);
  const server = createServer(async (req, res) => {
    try {
      const response = await handle(toWebRequest(req));
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(500).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, resolve);
  });
  const { port } = server.address() as AddressInfo;
  const host = options.host.includes(':') ? `[${options.host}]` : options.host;
  return {
    url: `http://${host}:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

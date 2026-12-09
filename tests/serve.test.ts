import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  formatRequestLog,
  isServeCommand,
  parseServeArgs,
} from '../src/commands/serve.js';
import { DEFAULT_SERVE_MAX_MB, SPEECH_MODELS_DIR } from '../src/config.js';
import { getGigaamModelPaths } from '../src/models/registry.js';
import {
  createTranscriptionHandler,
  type RunningTranscriptionServer,
  startTranscriptionServer,
} from '../src/server/transcriptionServer.js';
import { createGigaamRecognizer } from '../src/stt/gigaam.js';
import type { SpeechSegment, TranscriptionRequestLog } from '../src/types.js';
import { HAS_FFMPEG } from './helpers.js';

const SEGMENTS: SpeechSegment[] = [
  { start: 0.5, end: 2, text: 'Привет, Гриша.' },
  { start: 4.5, end: 6.25, text: 'Как дела?' },
];

const SPEECH = join(import.meta.dir, 'fixtures', 'speech-ru.ogg');
const GIGAAM_PATHS = getGigaamModelPaths(SPEECH_MODELS_DIR);
const HAS_GIGAAM = HAS_FFMPEG && existsSync(GIGAAM_PATHS.encoder) && existsSync(GIGAAM_PATHS.vad);

/** A transcriber that remembers the files it was given and whether they existed then */
function fakeTranscriber(segments = SEGMENTS) {
  const seen: { file: string; existed: boolean }[] = [];
  async function* transcribe(file: string): AsyncGenerator<SpeechSegment> {
    seen.push({ file, existed: existsSync(file) });
    yield* segments;
  }
  return { transcribe, seen };
}

function upload(fields: Record<string, string> = {}, file: Blob | null = new File(['OggS-fake'], 'voice.ogg')) {
  const form = new FormData();
  if (file) form.append('file', file);
  form.append('model', 'gigaam');
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  return form;
}

function post(form: FormData | string, headers: Record<string, string> = {}) {
  return new Request('http://brfly.test/v1/audio/transcriptions', {
    method: 'POST',
    body: form,
    headers,
  });
}

describe('isServeCommand', () => {
  test('detects serve', () => {
    expect(isServeCommand(['serve'])).toBe(true);
    expect(isServeCommand(['serve', '--port', '1'])).toBe(true);
  });

  test('keeps other commands and paths', () => {
    expect(isServeCommand(['t', 'serve'])).toBe(false);
    expect(isServeCommand(['/path/to/media'])).toBe(false);
    expect(isServeCommand([])).toBe(false);
  });
});

describe('parseServeArgs', () => {
  test('defaults to local gigaam without a key', () => {
    const opts = parseServeArgs(['serve'], {});
    expect(opts.host).toBe('127.0.0.1');
    expect(opts.port).toBe(8765);
    expect(opts.model).toBe('gigaam');
    expect(opts.apiKey).toBeUndefined();
    expect(opts.maxMb).toBe(DEFAULT_SERVE_MAX_MB);
    expect(opts.threads).toBeGreaterThan(0);
  });

  test('parses options; the flag wins over BRFLY_API_KEY', () => {
    const opts = parseServeArgs(
      ['serve', '--host', '0.0.0.0', '-p', '9000', '-m', 'gigaam:v3', '--api-key', 'flag', '--max-mb', '5'],
      { BRFLY_API_KEY: 'env' },
    );
    expect(opts).toMatchObject({ host: '0.0.0.0', port: 9000, model: 'gigaam:v3', apiKey: 'flag', maxMb: 5 });
  });

  test('takes the key from BRFLY_API_KEY', () => {
    expect(parseServeArgs(['serve'], { BRFLY_API_KEY: 'env' }).apiKey).toBe('env');
  });
});

describe('formatRequestLog', () => {
  test('shows file, audio length and time', () => {
    const line = formatRequestLog({
      method: 'POST',
      path: '/v1/audio/transcriptions',
      status: 200,
      ms: 1234,
      file: 'voice.ogg',
      bytes: 20480,
      audioSeconds: 6.25,
    });
    expect(line).toBe('brfly: 200 POST /v1/audio/transcriptions · voice.ogg (20 KB) · 6.3s audio · 1234ms\n');
  });

  test('shows the error', () => {
    expect(formatRequestLog({ method: 'GET', path: '/x', status: 404, ms: 1, error: 'Unknown' })).toBe(
      'brfly: 404 GET /x · 1ms · Unknown\n',
    );
  });
});

describe('createTranscriptionHandler', () => {
  test('answers OpenAI json with the transcript and removes the upload', async () => {
    const fake = fakeTranscriber();
    const handle = createTranscriptionHandler({ transcribe: fake.transcribe, model: 'gigaam:v4' });
    const response = await handle(post(upload()));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: 'Привет, Гриша.\n\nКак дела?' });
    expect(fake.seen).toHaveLength(1);
    expect(fake.seen[0].existed).toBe(true);
    expect(fake.seen[0].file.endsWith('.ogg')).toBe(true);
    expect(existsSync(fake.seen[0].file)).toBe(false);
  });

  test('also serves the path without /v1', async () => {
    const handle = createTranscriptionHandler({ transcribe: fakeTranscriber().transcribe, model: 'm' });
    const request = new Request('http://brfly.test/audio/transcriptions', { method: 'POST', body: upload() });
    expect((await handle(request)).status).toBe(200);
  });

  test('text, srt and vtt formats', async () => {
    const handle = createTranscriptionHandler({ transcribe: fakeTranscriber().transcribe, model: 'm' });
    expect(await (await handle(post(upload({ response_format: 'text' })))).text()).toBe(
      'Привет, Гриша.\n\nКак дела?\n',
    );
    expect(await (await handle(post(upload({ response_format: 'srt' })))).text()).toBe(
      '1\n00:00:00,500 --> 00:00:02,000\nПривет, Гриша.\n\n2\n00:00:04,500 --> 00:00:06,250\nКак дела?\n\n',
    );
    const vtt = await handle(post(upload({ response_format: 'vtt' })));
    expect(vtt.headers.get('content-type')).toContain('text/vtt');
    expect(await vtt.text()).toBe(
      'WEBVTT\n\n00:00:00.500 --> 00:00:02.000\nПривет, Гриша.\n\n00:00:04.500 --> 00:00:06.250\nКак дела?\n\n',
    );
  });

  test('verbose_json has segments, duration and language', async () => {
    const handle = createTranscriptionHandler({ transcribe: fakeTranscriber().transcribe, model: 'm' });
    const body = await (await handle(post(upload({ response_format: 'verbose_json', language: 'en' })))).json();
    expect(body).toEqual({
      task: 'transcribe',
      language: 'en',
      duration: 6.25,
      text: 'Привет, Гриша.\n\nКак дела?',
      segments: [
        { id: 0, start: 0.5, end: 2, text: 'Привет, Гриша.' },
        { id: 1, start: 4.5, end: 6.25, text: 'Как дела?' },
      ],
    });
  });

  test('silence gives an empty transcript', async () => {
    const handle = createTranscriptionHandler({ transcribe: fakeTranscriber([]).transcribe, model: 'm' });
    expect(await (await handle(post(upload()))).json()).toEqual({ text: '' });
  });

  test('requires the API key when one is set', async () => {
    const handle = createTranscriptionHandler({
      transcribe: fakeTranscriber().transcribe,
      model: 'm',
      apiKey: 'secret',
    });
    const denied = await handle(post(upload()));
    expect(denied.status).toBe(401);
    expect((await denied.json()).error.type).toBe('authentication_error');
    expect((await handle(post(upload(), { authorization: 'Bearer wrong' }))).status).toBe(401);
    expect((await handle(post(upload(), { authorization: 'Bearer secret' }))).status).toBe(200);
    // health stays open for probes
    expect((await handle(new Request('http://brfly.test/health'))).status).toBe(200);
  });

  test('rejects bad requests in the OpenAI error shape', async () => {
    const fake = fakeTranscriber();
    const handle = createTranscriptionHandler({ transcribe: fake.transcribe, model: 'm' });

    const noFile = await handle(post(upload({}, null)));
    expect(noFile.status).toBe(400);
    expect((await noFile.json()).error.message).toBe('Missing "file" field');

    expect((await handle(post(upload({}, new File([], 'empty.ogg'))))).status).toBe(400);
    expect((await handle(post(upload({ response_format: 'mp3' })))).status).toBe(400);
    expect((await handle(post('not a form', { 'content-type': 'text/plain' }))).status).toBe(400);
    expect(fake.seen).toHaveLength(0);
  });

  test('rejects files over maxBytes', async () => {
    const fake = fakeTranscriber();
    const handle = createTranscriptionHandler({ transcribe: fake.transcribe, model: 'm', maxBytes: 100 });
    const response = await handle(post(upload({}, new File([new Uint8Array(500)], 'big.ogg'))));
    expect(response.status).toBe(413);
    expect(fake.seen).toHaveLength(0);
  });

  test('an undecodable upload is a 400, any other failure a 500', async () => {
    const failing = (message: string) =>
      createTranscriptionHandler({
        model: 'm',
        // biome-ignore lint/correctness/useYield: fails before the first phrase
        transcribe: async function* () {
          throw new Error(message);
        },
      });
    expect((await failing('ffmpeg failed to decode /tmp/x: Invalid data')(post(upload()))).status).toBe(400);
    const crashed = await failing('onnx exploded')(post(upload()));
    expect(crashed.status).toBe(500);
    expect((await crashed.json()).error.message).toBe('Transcription failed');
  });

  test('ignores a path-like file name when naming the temp file', async () => {
    const fake = fakeTranscriber();
    const handle = createTranscriptionHandler({ transcribe: fake.transcribe, model: 'm' });
    await handle(post(upload({}, new File(['x'], '../../etc/passwd'))));
    expect(fake.seen[0].file).toMatch(/brfly-serve-[^/]+\/input$/);
  });

  test('lists the model, answers health, 404 and 405', async () => {
    const handle = createTranscriptionHandler({ transcribe: fakeTranscriber().transcribe, model: 'gigaam:v4' });
    const models = await (await handle(new Request('http://brfly.test/v1/models'))).json();
    expect(models.data[0]).toMatchObject({ id: 'gigaam:v4', object: 'model' });
    expect(await (await handle(new Request('http://brfly.test/health'))).json()).toEqual({
      status: 'ok',
      model: 'gigaam:v4',
    });
    expect((await handle(new Request('http://brfly.test/v1/chat/completions', { method: 'POST' }))).status).toBe(404);
    expect((await handle(new Request('http://brfly.test/v1/audio/transcriptions'))).status).toBe(405);
  });

  test('runs one transcription at a time', async () => {
    let running = 0;
    let peak = 0;
    const handle = createTranscriptionHandler({
      model: 'm',
      transcribe: async function* () {
        running += 1;
        peak = Math.max(peak, running);
        await Bun.sleep(20);
        yield SEGMENTS[0];
        running -= 1;
      },
    });
    const responses = await Promise.all([1, 2, 3].map(() => handle(post(upload()))));
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(peak).toBe(1);
  });

  test('reports every request', async () => {
    const entries: TranscriptionRequestLog[] = [];
    const handle = createTranscriptionHandler({
      transcribe: fakeTranscriber().transcribe,
      model: 'm',
      onRequest: (entry) => entries.push(entry),
    });
    await handle(post(upload()));
    await handle(new Request('http://brfly.test/nope'));
    expect(entries[0]).toMatchObject({ status: 200, file: 'voice.ogg', bytes: 9, audioSeconds: 6.25 });
    expect(entries[1]).toMatchObject({ status: 404, method: 'GET', path: '/nope' });
  });
});

describe('startTranscriptionServer', () => {
  let server: RunningTranscriptionServer;

  beforeAll(async () => {
    server = await startTranscriptionServer({
      host: '127.0.0.1',
      port: 0,
      model: 'gigaam:v4',
      apiKey: 'secret',
      transcribe: fakeTranscriber().transcribe,
    });
  });

  afterAll(() => server.close());

  test('serves multipart uploads over HTTP like the OpenAI API', async () => {
    const response = await fetch(`${server.url}/v1/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: 'Bearer secret' },
      body: upload(),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: 'Привет, Гриша.\n\nКак дела?' });
  });

  test('passes errors through', async () => {
    const response = await fetch(`${server.url}/v1/audio/transcriptions`, { method: 'POST', body: upload() });
    expect(response.status).toBe(401);
  });
});

describe.skipIf(!HAS_GIGAAM)('GigaAM over HTTP (needs the model and ffmpeg)', () => {
  let server: RunningTranscriptionServer;

  beforeAll(async () => {
    const recognizer = await createGigaamRecognizer(GIGAAM_PATHS, 4);
    server = await startTranscriptionServer({
      host: '127.0.0.1',
      port: 0,
      model: 'gigaam:v4',
      transcribe: (file) => recognizer.transcribe(file),
    });
  });

  afterAll(() => server.close());

  test('transcribes a voice message twice with one loaded model', async () => {
    const ogg = new File([await Bun.file(SPEECH).arrayBuffer()], 'voice.ogg');
    for (let i = 0; i < 2; i += 1) {
      const response = await fetch(`${server.url}/v1/audio/transcriptions`, {
        method: 'POST',
        body: upload({}, ogg),
      });
      expect(response.status).toBe(200);
      expect((await response.json()).text).toContain('лукоморья');
    }
  }, 60_000);

  test('a file that is not audio is a 400', async () => {
    const response = await fetch(`${server.url}/v1/audio/transcriptions`, {
      method: 'POST',
      body: upload({}, new File(['definitely not audio'], 'voice.ogg')),
    });
    expect(response.status).toBe(400);
  }, 30_000);
});

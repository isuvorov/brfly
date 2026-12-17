import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { formatRequestLog, isServeCommand, parseServeArgs } from '../src/commands/serve.js';
import { DEFAULT_SERVE_MAX_MB, SPEECH_MODELS_DIR } from '../src/config.js';
import { getGigaamModelPaths } from '../src/models/registry.js';
import { createSpeechService } from '../src/server/speechService.js';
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

function upload(
  fields: Record<string, string> = {},
  file: Blob | null = new File(['OggS-fake'], 'voice.ogg'),
) {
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

  test('--models / BRFLY_MODELS and --no-pull / BRFLY_PULL', () => {
    expect(parseServeArgs(['serve'], {})).toMatchObject({ models: [], pull: true });
    expect(
      parseServeArgs(['serve'], { BRFLY_MODELS: 'parakeet,whisper:turbo', BRFLY_PULL: '0' }),
    ).toMatchObject({ models: ['parakeet', 'whisper:turbo'], pull: false });
    expect(parseServeArgs(['serve', '--models', 'parakeet', '--no-pull'], {})).toMatchObject({
      models: ['parakeet'],
      pull: false,
    });
  });

  test('parses options; the flag wins over BRFLY_API_KEY', () => {
    const opts = parseServeArgs(
      [
        'serve',
        '--host',
        '0.0.0.0',
        '-p',
        '9000',
        '-m',
        'gigaam:v3',
        '--api-key',
        'flag',
        '--max-mb',
        '5',
      ],
      { BRFLY_API_KEY: 'env' },
    );
    expect(opts).toMatchObject({
      host: '0.0.0.0',
      port: 9000,
      model: 'gigaam:v3',
      apiKey: 'flag',
      maxMb: 5,
    });
  });

  test('takes the key from BRFLY_API_KEY', () => {
    expect(parseServeArgs(['serve'], { BRFLY_API_KEY: 'env' }).apiKey).toBe('env');
  });
});

describe('formatRequestLog', () => {
  test('shows model, file, audio length, ×realtime and time', () => {
    const line = formatRequestLog({
      method: 'POST',
      path: '/v1/audio/transcriptions',
      status: 200,
      ms: 1234,
      model: 'gigaam:v4',
      file: 'voice.ogg',
      bytes: 20480,
      audioSeconds: 6.25,
    });
    expect(line).toMatch(
      /^\d\d:\d\d:\d\d POST {3}transcribe gigaam:v4 voice\.ogg 20 KB +200 +1\.2s {2}6\.3s audio · ×5$/,
    );
  });

  test('shows the error, never a key', () => {
    const line = formatRequestLog({
      method: 'POST',
      path: '/mcp/auth/s3cret',
      status: 401,
      ms: 1,
      error: 'Invalid API key',
    });
    expect(line).toContain('/mcp/auth/…');
    expect(line).not.toContain('s3cret');
    expect(line).toMatch(/401 +1ms {2}Invalid API key$/);
  });
});

describe('createTranscriptionHandler', () => {
  test('a request naming a variant gets the second pass; others do not', async () => {
    const fake = fakeTranscriber();
    const refined: number[] = [];
    const handle = createTranscriptionHandler({
      transcribe: fake.transcribe,
      model: 'gigaam:v4',
      variants: {
        'gigaam-precise': async (segments) => {
          refined.push(segments.length);
          return segments.map((s) => ({ ...s, text: s.text.toUpperCase() }));
        },
      },
    });
    const form = (model: string) => {
      const f = new FormData();
      f.append('file', new File(['OggS-fake'], 'voice.ogg'));
      f.append('model', model);
      f.append('response_format', 'text');
      return f;
    };
    expect(await (await handle(post(form('gigaam')))).text()).toBe('Привет, Гриша.\n\nКак дела?\n');
    expect(await (await handle(post(form('gigaam-precise')))).text()).toBe(
      'ПРИВЕТ, ГРИША.\n\nКАК ДЕЛА?\n',
    );
    // LiteLLM may keep its provider prefix
    expect(await (await handle(post(form('openai/gigaam-precise')))).text()).toStartWith('ПРИВЕТ');
    expect(refined).toEqual([2, 2]);

    const models = await (await handle(new Request('http://brfly.test/v1/models'))).json();
    expect(models.data.map((m: { id: string }) => m.id)).toEqual(['gigaam:v4', 'gigaam-precise']);
    const health = await (await handle(new Request('http://brfly.test/health'))).json();
    expect(health.variants).toEqual(['gigaam-precise']);
  });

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
    const handle = createTranscriptionHandler({
      transcribe: fakeTranscriber().transcribe,
      model: 'gigaam:v4',
    });
    const request = new Request('http://brfly.test/audio/transcriptions', {
      method: 'POST',
      body: upload(),
    });
    expect((await handle(request)).status).toBe(200);
  });

  test('text, srt and vtt formats', async () => {
    const handle = createTranscriptionHandler({
      transcribe: fakeTranscriber().transcribe,
      model: 'gigaam:v4',
    });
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
    const handle = createTranscriptionHandler({
      transcribe: fakeTranscriber().transcribe,
      model: 'gigaam:v4',
    });
    const body = await (
      await handle(post(upload({ response_format: 'verbose_json', language: 'en' })))
    ).json();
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
    const handle = createTranscriptionHandler({
      transcribe: fakeTranscriber([]).transcribe,
      model: 'gigaam:v4',
    });
    expect(await (await handle(post(upload()))).json()).toEqual({ text: '' });
  });

  test('requires the API key when one is set', async () => {
    const handle = createTranscriptionHandler({
      transcribe: fakeTranscriber().transcribe,
      model: 'gigaam:v4',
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
    const handle = createTranscriptionHandler({ transcribe: fake.transcribe, model: 'gigaam:v4' });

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
    const handle = createTranscriptionHandler({
      transcribe: fake.transcribe,
      model: 'gigaam:v4',
      maxBytes: 100,
    });
    const response = await handle(post(upload({}, new File([new Uint8Array(500)], 'big.ogg'))));
    expect(response.status).toBe(413);
    expect(fake.seen).toHaveLength(0);
  });

  test('an undecodable upload is a 400, any other failure a 500', async () => {
    const failing = (message: string) =>
      createTranscriptionHandler({
        model: 'gigaam:v4',
        // biome-ignore lint/correctness/useYield: fails before the first phrase
        transcribe: async function* () {
          throw new Error(message);
        },
      });
    expect(
      (await failing('ffmpeg failed to decode /tmp/x: Invalid data')(post(upload()))).status,
    ).toBe(400);
    const crashed = await failing('onnx exploded')(post(upload()));
    expect(crashed.status).toBe(500);
    expect((await crashed.json()).error.message).toBe('Transcription failed');
  });

  test('ignores a path-like file name when naming the temp file', async () => {
    const fake = fakeTranscriber();
    const handle = createTranscriptionHandler({ transcribe: fake.transcribe, model: 'gigaam:v4' });
    await handle(post(upload({}, new File(['x'], '../../etc/passwd'))));
    expect(fake.seen[0].file).toMatch(/brfly-serve-[^/]+\/input$/);
  });

  test('lists the model, answers health, 404 and 405', async () => {
    const handle = createTranscriptionHandler({
      transcribe: fakeTranscriber().transcribe,
      model: 'gigaam:v4',
    });
    const models = await (await handle(new Request('http://brfly.test/v1/models'))).json();
    expect(models.data[0]).toMatchObject({ id: 'gigaam:v4', object: 'model' });
    const health = await (await handle(new Request('http://brfly.test/health'))).json();
    expect(health).toMatchObject({ status: 'ok', app: 'brfly', model: 'gigaam:v4', busy: false });
    expect(health.variants).toBeUndefined();
    expect(
      (await handle(new Request('http://brfly.test/v1/chat/completions', { method: 'POST' })))
        .status,
    ).toBe(404);
    expect((await handle(new Request('http://brfly.test/v1/audio/transcriptions'))).status).toBe(
      405,
    );
  });

  test('runs one transcription at a time', async () => {
    let running = 0;
    let peak = 0;
    const handle = createTranscriptionHandler({
      model: 'gigaam:v4',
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
      model: 'gigaam:v4',
      onRequest: (entry) => entries.push(entry),
    });
    await handle(post(upload()));
    await handle(new Request('http://brfly.test/nope'));
    expect(entries[0]).toMatchObject({
      status: 200,
      file: 'voice.ogg',
      bytes: 9,
      audioSeconds: 6.25,
    });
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
    const response = await fetch(`${server.url}/v1/audio/transcriptions`, {
      method: 'POST',
      body: upload(),
    });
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

describe('speakers and sound events over the OpenAI endpoint', () => {
  function analyzedHandler(defaults?: { speakers?: boolean | number; events?: boolean }) {
    const asked: unknown[] = [];
    const service = createSpeechService({
      model: 'gigaam:v4',
      transcribe: fakeTranscriber().transcribe,
      analyze: async (_file, segments, options) => {
        asked.push(options);
        return {
          segments: segments.map((s, i) => ({ ...s, speaker: `S${i + 1}` })),
          speakers: [
            { label: 'S1', seconds: 1.5 },
            { label: 'S2', seconds: 1.75 },
          ],
          events: [{ start: 2.5, end: 4, label: 'laughter', source: 'Laughter', score: 0.7 }],
        };
      },
    });
    return { handle: createTranscriptionHandler({ service, analysis: defaults }), asked };
  }

  test('plain requests stay plain OpenAI: no analysis, no extra fields', async () => {
    const { handle, asked } = analyzedHandler();
    expect(await (await handle(post(upload()))).json()).toEqual({
      text: 'Привет, Гриша.\n\nКак дела?',
    });
    expect(asked).toEqual([]);
  });

  test('speakers and events form fields', async () => {
    const { handle, asked } = analyzedHandler();
    const body = await (
      await handle(post(upload({ speakers: '2', events: 'true', response_format: 'verbose_json' })))
    ).json();
    expect(asked).toEqual([{ speakers: 2, events: true }]);
    expect(body.segments[1]).toMatchObject({ speaker: 'S2', text: 'Как дела?' });
    expect(body.speakers).toHaveLength(2);
    expect(body.events[0].label).toBe('laughter');
    expect(body.text).toBe('S1: Привет, Гриша.\n\n[laughter 0:03–0:04]\n\nS2: Как дела?');
    const srt = await (
      await handle(post(upload({ speakers: 'auto', response_format: 'srt' })))
    ).text();
    expect(srt).toContain('S1: Привет, Гриша.');
  });

  test('server defaults apply; a bad value is a 400', async () => {
    const { handle, asked } = analyzedHandler({ speakers: true, events: false });
    await handle(post(upload()));
    expect(asked).toEqual([{ speakers: true, events: false }]);
    const bad = await handle(post(upload({ speakers: 'lots' })));
    expect(bad.status).toBe(400);
  });
});

describe('several models in one server', () => {
  function engine(name: string) {
    const seen: string[] = [];
    async function* transcribe(file: string): AsyncGenerator<SpeechSegment> {
      seen.push(file);
      yield { start: 0, end: 1, text: name };
    }
    return { name, transcribe, seen };
  }
  const text = (model: string) => {
    const f = new FormData();
    f.append('file', new File(['OggS-fake'], 'voice.ogg'));
    f.append('model', model);
    f.append('response_format', 'text');
    return f;
  };

  test('answers each model with its own recognizer and lists them all', async () => {
    const gigaam = engine('gigaam');
    const parakeet = engine('parakeet');
    const handle = createTranscriptionHandler({
      service: createSpeechService({ engines: [gigaam, parakeet] }),
    });
    expect(await (await handle(post(text('parakeet')))).text()).toBe('parakeet\n');
    expect(await (await handle(post(text('openai/gigaam')))).text()).toBe('gigaam\n');
    const models = await (await handle(new Request('http://brfly.test/v1/models'))).json();
    expect(models.data.map((m: { id: string }) => m.id)).toEqual(['gigaam', 'parakeet']);
    const health = await (await handle(new Request('http://brfly.test/health'))).json();
    expect(health.models).toEqual(['gigaam', 'parakeet']);
    const root = await (await handle(new Request('http://brfly.test/'))).json();
    expect(root.models).toEqual(['gigaam', 'parakeet']);
  });

  test('an unknown model is a fast OpenAI 404, the upload never reaches a recognizer', async () => {
    const gigaam = engine('gigaam');
    const handle = createTranscriptionHandler({
      service: createSpeechService({ engines: [gigaam] }),
    });
    const response = await handle(post(text('whisper')));
    expect(response.status).toBe(404);
    const body = await response.json();
    expect(body.error).toMatchObject({
      type: 'invalid_request_error',
      code: 'model_not_found',
      param: 'model',
    });
    expect(body.error.message).toContain('"whisper" is not served here. Available: gigaam');
    expect(gigaam.seen).toHaveLength(0);
  });
});

describe.skipIf(!HAS_GIGAAM)(
  'GigaAM on audio too short to decode (needs the model and ffmpeg)',
  () => {
    // onnxruntime aborts the process (not a JS exception) on an empty or few-sample input:
    // one such upload took the server down for every request after it
    test('an empty track and a few samples give no text and keep the process alive', async () => {
      const { mkdtemp, rm } = await import('node:fs/promises');
      const { tmpdir } = await import('node:os');
      const { execa } = await import('execa');
      const dir = await mkdtemp(join(tmpdir(), 'brfly-short-'));
      try {
        const make = async (name: string, seconds: string) => {
          const file = join(dir, name);
          await execa('ffmpeg', [
            '-nostdin',
            '-loglevel',
            'error',
            '-f',
            'lavfi',
            '-i',
            'anullsrc=r=16000:cl=mono',
            '-t',
            seconds,
            file,
          ]);
          return file;
        };
        const recognizer = await createGigaamRecognizer(GIGAAM_PATHS, 2);
        for (const file of [await make('empty.wav', '0'), await make('tiny.wav', '0.002')]) {
          const segments: SpeechSegment[] = [];
          for await (const segment of recognizer.transcribe(file)) segments.push(segment);
          expect(segments).toEqual([]);
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  },
);

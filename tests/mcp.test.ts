import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { isMcpCommand, parseMcpArgs } from '../src/commands/mcp.js';
import { extractPathKey } from '../src/server/mcpHttp.js';
import { createMcpServer, renderTranscript, resolveLocalFile } from '../src/server/mcpServer.js';
import { createSpeechService } from '../src/server/speechService.js';
import {
  type RunningTranscriptionServer,
  startTranscriptionServer,
} from '../src/server/transcriptionServer.js';
import type { SpeechSegment, TranscriptionRequestLog } from '../src/types.js';

const SEGMENTS: SpeechSegment[] = [
  { start: 0.5, end: 2, text: 'Привет, Гриша.' },
  { start: 4.5, end: 6.25, text: 'Как дела?' },
];

let dir: string;
let audio: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'brfly-mcp-test-'));
  audio = join(dir, 'voice.ogg');
  await writeFile(audio, 'OggS-fake');
});
afterAll(() => rm(dir, { recursive: true, force: true }));

function service(seen: string[] = []) {
  return createSpeechService({
    model: 'gigaam:v4',
    variants: { 'gigaam-precise': async (s) => s.map((x) => ({ ...x, text: `${x.text}!` })) },
    transcribe: async function* (file) {
      seen.push(file);
      yield* SEGMENTS;
    },
  });
}

async function connect(options: Parameters<typeof createMcpServer>[0]) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMcpServer(options).connect(serverSide);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(clientSide);
  return client;
}

const textOf = (result: unknown) =>
  (result as { content: Array<{ text: string }> }).content.map((c) => c.text).join('');

describe('MCP tools', () => {
  test('lists transcribe, list_models and status', async () => {
    const client = await connect({ service: service(), modelsDir: dir });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(['transcribe', 'list_models', 'status']);
    const transcribe = tools[0];
    expect(transcribe.description).toContain('gigaam-precise');
    expect(Object.keys(transcribe.inputSchema.properties ?? {})).toEqual([
      'path',
      'url',
      'model',
      'format',
      'speakers',
      'events',
    ]);
  });

  test('transcribes a local file, with a variant and in srt', async () => {
    const seen: string[] = [];
    const client = await connect({ service: service(seen), modelsDir: dir });
    const plain = await client.callTool({ name: 'transcribe', arguments: { path: audio } });
    expect(textOf(plain)).toBe('Привет, Гриша.\n\nКак дела?');
    expect(seen).toEqual([audio]);
    const precise = await client.callTool({
      name: 'transcribe',
      arguments: { path: audio, model: 'gigaam-precise', format: 'srt' },
    });
    expect(textOf(precise)).toStartWith('1\n00:00:00,500 --> 00:00:02,000\nПривет, Гриша.!');
  });

  test('sends progress when the client asks for it', async () => {
    const client = await connect({
      service: service(),
      modelsDir: dir,
      probeDuration: async () => 7,
    });
    const progress: Array<{ progress: number; total?: number }> = [];
    await client.callTool({ name: 'transcribe', arguments: { path: audio } }, undefined, {
      onprogress: (p) => progress.push(p),
    });
    expect(progress.map((p) => [p.progress, p.total])).toEqual([
      [2, 7],
      [6, 7],
    ]);
  });

  test('downloads a url within the size limit', async () => {
    const fetched: string[] = [];
    const fakeFetch = (async (url: URL) => {
      fetched.push(String(url));
      return new Response('x'.repeat(10));
    }) as unknown as typeof fetch;
    const seen: string[] = [];
    const client = await connect({ service: service(seen), modelsDir: dir, fetch: fakeFetch });
    const ok = await client.callTool({
      name: 'transcribe',
      arguments: { url: 'https://example.test/call.m4a?x=1' },
    });
    expect(ok.isError).toBeFalsy();
    expect(fetched).toEqual(['https://example.test/call.m4a?x=1']);
    expect(seen[0]).toMatch(/brfly-mcp-.+\/input\.m4a$/);

    const small = await connect({
      service: service(),
      modelsDir: dir,
      fetch: fakeFetch,
      maxBytes: 5,
    });
    const big = await small.callTool({
      name: 'transcribe',
      arguments: { url: 'https://example.test/a.ogg' },
    });
    expect(big.isError).toBe(true);
    expect(textOf(big)).toContain('larger than 5 bytes');
  });

  test('refuses bad input as a tool error, not a crash', async () => {
    const client = await connect({ service: service(), modelsDir: dir });
    const both = await client.callTool({
      name: 'transcribe',
      arguments: { path: audio, url: 'https://example.test/a.ogg' },
    });
    expect(both.isError).toBe(true);
    expect(textOf(both)).toContain('exactly one');
    const missing = await client.callTool({
      name: 'transcribe',
      arguments: { path: join(dir, 'nope.ogg') },
    });
    expect(textOf(missing)).toContain('No such file');
    const link = await client.callTool({
      name: 'transcribe',
      arguments: { path: 'http://x/a.ogg' },
    });
    expect(textOf(link)).toContain('pass a link as "url"');
  });

  test('asks for speakers and events by default; the caller may turn them off', async () => {
    const asked: unknown[] = [];
    const svc = createSpeechService({
      model: 'gigaam:v4',
      transcribe: async function* () {
        yield* SEGMENTS;
      },
      analyze: async (_file, segments, options) => {
        asked.push(options);
        return {
          segments: segments.map((s) => ({ ...s, speaker: 'Игорь' })),
          speakers: [{ label: 'Игорь', seconds: 3.25, name: 'Игорь', similarity: 0.8 }],
          events: [],
        };
      },
    });
    const client = await connect({ service: svc, modelsDir: dir });
    const named = await client.callTool({ name: 'transcribe', arguments: { path: audio } });
    expect(textOf(named)).toBe('Игорь: Привет, Гриша.\n\nКак дела?');
    await client.callTool({
      name: 'transcribe',
      arguments: { path: audio, speakers: 3, events: false },
    });
    const json = JSON.parse(
      textOf(
        await client.callTool({ name: 'transcribe', arguments: { path: audio, format: 'json' } }),
      ),
    );
    expect(json.speakers[0].name).toBe('Игорь');
    expect(asked).toEqual([
      { speakers: true, events: true },
      { speakers: 3, events: false },
      { speakers: true, events: true },
    ]);
  });

  test('status and list_models answer JSON', async () => {
    const svc = service();
    const client = await connect({ service: svc, modelsDir: dir });
    await client.callTool({ name: 'transcribe', arguments: { path: audio } });
    const status = JSON.parse(textOf(await client.callTool({ name: 'status', arguments: {} })));
    expect(status).toMatchObject({ model: 'gigaam:v4', busy: false, bySource: { mcp: 1 } });
    const models = JSON.parse(
      textOf(await client.callTool({ name: 'list_models', arguments: {} })),
    );
    expect(models.served).toEqual(['gigaam:v4', 'gigaam-precise']);
    expect(models.models.find((m: { name: string }) => m.name === 'gigaam:v4')).toMatchObject({
      served: true,
      installed: false,
    });
  });
});

describe('MCP helpers', () => {
  test('resolveLocalFile refuses directories and URLs', async () => {
    expect(await resolveLocalFile(audio)).toBe(audio);
    await expect(resolveLocalFile(dir)).rejects.toThrow('Not a file');
    await expect(resolveLocalFile('file:///etc/passwd')).rejects.toThrow('"url"');
  });

  test('renderTranscript json carries model and segments', () => {
    const json = JSON.parse(renderTranscript('json', SEGMENTS, { model: 'm', audioSeconds: 6.25 }));
    expect(json).toMatchObject({ model: 'm', duration: 6.25, segments: SEGMENTS });
  });

  test('extractPathKey', () => {
    expect(extractPathKey('/mcp/auth/abc')).toBe('abc');
    expect(extractPathKey('/mcp/auth/abc/')).toBe('abc');
    expect(extractPathKey('/mcp/auth/')).toBeNull();
    expect(extractPathKey('/mcp')).toBeNull();
  });

  test('brfly mcp args', () => {
    expect(isMcpCommand(['mcp'])).toBe(true);
    expect(isMcpCommand(['t', 'mcp'])).toBe(false);
    expect(parseMcpArgs(['mcp'], {})).toMatchObject({ model: 'gigaam' });
    expect(
      parseMcpArgs(['mcp', '-m', 'parakeet', '--max-mb', '50'], { BRFLY_MODEL: 'x' }),
    ).toMatchObject({
      model: 'parakeet',
      maxMb: 50,
    });
    expect(parseMcpArgs(['mcp'], { BRFLY_MODEL: 'parakeet', BRFLY_THREADS: '2' })).toMatchObject({
      model: 'parakeet',
      threads: 2,
    });
  });
});

describe('MCP over HTTP (brfly serve /mcp)', () => {
  let server: RunningTranscriptionServer;
  const seen: string[] = [];
  const logged: TranscriptionRequestLog[] = [];

  beforeAll(async () => {
    server = await startTranscriptionServer({
      host: '127.0.0.1',
      port: 0,
      apiKey: 'secret',
      service: service(seen),
      modelsDir: dir,
      onRequest: (entry) => logged.push(entry),
    });
  });
  afterAll(() => server.close());

  async function httpClient(url: string, headers: Record<string, string> = {}) {
    const client = new Client({ name: 'test', version: '0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
    );
    return client;
  }

  test('works with a Bearer header', async () => {
    const client = await httpClient(`${server.url}/mcp`, { authorization: 'Bearer secret' });
    const result = await client.callTool({ name: 'transcribe', arguments: { path: audio } });
    expect(textOf(result)).toBe('Привет, Гриша.\n\nКак дела?');
    await client.close();
  });

  test('logs a tool call once its stream ended, with the audio it recognized', async () => {
    logged.length = 0;
    const client = await httpClient(`${server.url}/mcp`, { authorization: 'Bearer secret' });
    await client.callTool({ name: 'transcribe', arguments: { path: audio } });
    await client.callTool({ name: 'transcribe', arguments: { path: '/nope.ogg' } });
    await client.close();
    const calls = logged.filter((entry) => entry.tool === 'transcribe');
    expect(calls[0]).toMatchObject({ status: 200, model: 'gigaam:v4', audioSeconds: 6.25 });
    expect(calls[0].error).toBeUndefined();
    expect(calls[1].error).toContain('No such file');
    expect(logged.some((entry) => entry.tool === 'initialize')).toBe(true);
  });

  test('works with the key in the path', async () => {
    const client = await httpClient(`${server.url}/mcp/auth/secret`);
    expect((await client.listTools()).tools).toHaveLength(3);
    await client.close();
  });

  test('refuses a wrong key, answers GET with 405 and preflight with CORS', async () => {
    await expect(httpClient(`${server.url}/mcp/auth/wrong`)).rejects.toThrow();
    const noKey = await fetch(`${server.url}/mcp`, { method: 'POST', body: '{}' });
    expect(noKey.status).toBe(401);
    const get = await fetch(`${server.url}/mcp`, { headers: { authorization: 'Bearer secret' } });
    expect(get.status).toBe(405);
    const preflight = await fetch(`${server.url}/mcp`, { method: 'OPTIONS' });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
  });

  test('probes and metrics are open, /health hides pid from strangers', async () => {
    expect((await fetch(`${server.url}/__up/uptime-kuma`)).status).toBe(200);
    expect((await fetch(`${server.url}/health`, { method: 'HEAD' })).status).toBe(200);
    const anonymous = await (await fetch(`${server.url}/health`)).json();
    expect(anonymous.pid).toBeUndefined();
    const owner = await (
      await fetch(`${server.url}/health`, { headers: { authorization: 'Bearer secret' } })
    ).json();
    expect(owner.pid).toBe(process.pid);
    const metrics = await (await fetch(`${server.url}/metrics`)).text();
    expect(metrics).toContain('brfly_transcriptions_by_source_total{source="mcp"}');
    expect(metrics).toContain('brfly_http_requests_total{route="mcp",status="200"}');
  });
});

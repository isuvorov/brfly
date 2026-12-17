import { describe, expect, test } from 'bun:test';
import { CancelledError } from '../src/server/errors.js';
import { renderMetrics } from '../src/server/metrics.js';
import {
  createSpeechService,
  resolveModel,
  UnknownModelError,
  variantName,
} from '../src/server/speechService.js';
import type { SpeechSegment } from '../src/types.js';

const SEGMENTS: SpeechSegment[] = [
  { start: 0, end: 2, text: 'Раз.' },
  { start: 2, end: 6, text: 'Два.' },
];

function slowTranscriber(ms = 20) {
  const started: string[] = [];
  async function* transcribe(file: string): AsyncGenerator<SpeechSegment> {
    started.push(file);
    for (const segment of SEGMENTS) {
      await Bun.sleep(ms);
      yield segment;
    }
  }
  return { transcribe, started };
}

describe('variantName', () => {
  test('matches as is or after a provider prefix', () => {
    expect(variantName('gigaam-precise', ['gigaam-precise'])).toBe('gigaam-precise');
    expect(variantName('openai/gigaam-precise', ['gigaam-precise'])).toBe('gigaam-precise');
    expect(variantName('gigaam', ['gigaam-precise'])).toBeUndefined();
    expect(variantName(undefined, ['gigaam-precise'])).toBeUndefined();
  });
});

describe('createSpeechService', () => {
  test('runs jobs one at a time and counts them per model and source', async () => {
    const fake = slowTranscriber(5);
    const service = createSpeechService({
      transcribe: fake.transcribe,
      model: 'gigaam:v4',
      variants: {
        'gigaam-precise': async (s) => s.map((x) => ({ ...x, text: x.text.toUpperCase() })),
      },
    });
    expect(service.models).toEqual(['gigaam:v4', 'gigaam-precise']);
    const [a, b] = await Promise.all([
      service.run({ file: 'a', source: 'openai' }),
      service.run({ file: 'b', model: 'gigaam-precise', source: 'mcp' }),
    ]);
    expect(fake.started).toEqual(['a', 'b']);
    expect(a.model).toBe('gigaam:v4');
    expect(b.model).toBe('gigaam-precise');
    expect(b.segments[0].text).toBe('РАЗ.');
    expect(b.queuedMs).toBeGreaterThan(0);
    const stats = service.stats();
    expect(stats.byModel['gigaam:v4']).toMatchObject({ requests: 1, failed: 0, audioSeconds: 6 });
    expect(stats.byModel['gigaam-precise'].requests).toBe(1);
    expect(stats.bySource).toEqual({ openai: 1, mcp: 1 });
    expect(stats.busy).toBe(false);
    expect(stats.queued).toBe(0);
  });

  test('a job whose caller left while queued never starts', async () => {
    const fake = slowTranscriber(10);
    const service = createSpeechService({ transcribe: fake.transcribe, model: 'm' });
    const gone = new AbortController();
    const first = service.run({ file: 'first', source: 'openai' });
    const second = service.run({ file: 'second', source: 'openai', signal: gone.signal });
    expect(service.stats()).toMatchObject({ queued: 2 });
    gone.abort();
    await first;
    await expect(second).rejects.toBeInstanceOf(CancelledError);
    expect(fake.started).toEqual(['first']);
    expect(service.stats().cancelled).toBe(1);
    expect(service.stats().byModel.m.failed).toBe(0);
  });

  test('a running job stops at the next phrase when its caller leaves', async () => {
    const service = createSpeechService({ transcribe: slowTranscriber(10).transcribe, model: 'm' });
    const gone = new AbortController();
    const seen: string[] = [];
    const job = service.run({
      file: 'x',
      source: 'mcp',
      signal: gone.signal,
      onSegment: (s) => {
        seen.push(s.text);
        gone.abort();
      },
    });
    await expect(job).rejects.toBeInstanceOf(CancelledError);
    expect(seen).toEqual(['Раз.']);
  });

  test('a failure is counted and remembered, and the queue goes on', async () => {
    let calls = 0;
    const service = createSpeechService({
      model: 'm',
      // biome-ignore lint/correctness/useYield: fails before the first phrase
      transcribe: async function* () {
        calls += 1;
        if (calls === 1) throw new Error('onnx exploded');
      },
    });
    await expect(service.run({ file: 'a', source: 'openai' })).rejects.toThrow('onnx exploded');
    await service.run({ file: 'b', source: 'openai' });
    const stats = service.stats();
    expect(stats.byModel.m).toMatchObject({ requests: 2, failed: 1 });
    expect(stats.lastError?.message).toBe('onnx exploded');
  });
});

describe('analysis', () => {
  test('runs only when asked, inside the queue; a failure still answers with the transcript', async () => {
    const failures: unknown[] = [];
    let calls = 0;
    const service = createSpeechService({
      transcribe: slowTranscriber(0).transcribe,
      model: 'm',
      analyze: async () => {
        calls += 1;
        throw new Error('no network for speaker:campplus');
      },
      onAnalysisError: (error) => failures.push(error),
    });
    const plain = await service.run({ file: 'a', source: 'openai' });
    expect(calls).toBe(0);
    expect(plain.speakers).toEqual([]);
    const asked = await service.run({ file: 'a', source: 'mcp', analysis: { speakers: true } });
    expect(calls).toBe(1);
    expect(asked.segments).toHaveLength(2);
    expect(failures).toHaveLength(1);
    expect(service.stats().lastError?.message).toContain('analysis: no network');
  });
});

describe('renderMetrics', () => {
  test('renders Prometheus text with per-model counters', async () => {
    const service = createSpeechService({
      transcribe: slowTranscriber(0).transcribe,
      model: 'gigaam:v4',
    });
    await service.run({ file: 'a', source: 'openai' });
    const text = renderMetrics(
      service.stats(),
      { requests: { 'transcriptions 200': 3, 'mcp 401': 1 } },
      { version: '1.2.3' },
      service.stats().startedAt + 61_000,
    );
    expect(text).toContain('# TYPE brfly_transcriptions_total counter');
    expect(text).toContain('brfly_info{version="1.2.3",model="gigaam:v4"} 1');
    expect(text).toContain('brfly_uptime_seconds 61');
    expect(text).toContain('brfly_transcriptions_total{model="gigaam:v4"} 1');
    expect(text).toContain('brfly_audio_seconds_total{model="gigaam:v4"} 6');
    expect(text).toContain('brfly_transcriptions_by_source_total{source="openai"} 1');
    expect(text).toContain('brfly_http_requests_total{route="transcriptions",status="200"} 3');
    expect(text).toContain('brfly_http_requests_total{route="mcp",status="401"} 1');
    expect(text.endsWith('\n')).toBe(true);
  });
});

describe('resolveModel', () => {
  const table = {
    engines: [
      { name: 'gigaam', aliases: ['gigaam:v4'], variants: ['gigaam-precise'] },
      { name: 'parakeet', aliases: ['parakeet:v3'], variants: [] },
      { name: 'whisper:turbo', aliases: ['whisper:large-v3-turbo'], variants: [] },
    ],
  };

  test('picks the named model, an alias, a variant, or the default for no name', () => {
    expect(resolveModel('parakeet', table)).toMatchObject({
      model: 'parakeet',
      engine: 'parakeet',
    });
    expect(resolveModel('openai/gigaam:v4', table).model).toBe('gigaam');
    expect(resolveModel('Gigaam:latest', table).model).toBe('gigaam');
    expect(resolveModel('gigaam-precise', table)).toMatchObject({
      engine: 'gigaam',
      variant: 'gigaam-precise',
    });
    expect(resolveModel('whisper:large-v3-turbo', table).model).toBe('whisper:turbo');
    expect(resolveModel('', table).model).toBe('gigaam');
    expect(resolveModel(undefined, table).model).toBe('gigaam');
  });

  test('+speakers and +events ask for the analysis', () => {
    expect(resolveModel('openai/gigaam-precise+speakers+events', table)).toMatchObject({
      model: 'gigaam-precise',
      analysis: { speakers: true, events: true },
    });
    expect(resolveModel('parakeet+events', table).analysis).toEqual({ events: true });
  });

  test('an unknown name or modifier is refused, never answered by the default', () => {
    expect(() => resolveModel('whisper', table)).toThrow(UnknownModelError);
    expect(() => resolveModel('parakeet-precise', table)).toThrow(
      /Available: gigaam, gigaam-precise, parakeet, whisper:turbo/,
    );
    expect(() => resolveModel('gigaam+karaoke', table)).toThrow(UnknownModelError);
  });
});

describe('createSpeechService with several engines', () => {
  function engine(name: string, text: string) {
    const calls: Array<{ file: string; language?: string }> = [];
    async function* transcribe(
      file: string,
      options: { language?: string } = {},
    ): AsyncGenerator<SpeechSegment> {
      calls.push({ file, language: options.language });
      yield { start: 0, end: 1, text };
    }
    return { name, transcribe, calls };
  }

  test('routes each job to its model and shares one queue', async () => {
    const gigaam = engine('gigaam', 'гигаам');
    const parakeet = engine('parakeet', 'parakeet');
    const service = createSpeechService({
      engines: [
        { ...gigaam, aliases: ['gigaam:v4'] },
        { ...parakeet, aliases: ['parakeet:v3'] },
      ],
    });
    expect(service.models).toEqual(['gigaam', 'parakeet']);
    const [a, b, c] = await Promise.all([
      service.run({ file: 'a', model: 'parakeet', source: 'openai', language: 'en' }),
      service.run({ file: 'b', model: 'gigaam:v4', source: 'openai' }),
      service.run({ file: 'c', source: 'mcp' }),
    ]);
    expect([a.model, b.model, c.model]).toEqual(['parakeet', 'gigaam', 'gigaam']);
    expect(a.segments[0].text).toBe('parakeet');
    expect(parakeet.calls).toEqual([{ file: 'a', language: 'en' }]);
    expect(gigaam.calls.map((call) => call.file)).toEqual(['b', 'c']);
    expect(service.stats().models).toEqual(['gigaam', 'parakeet']);
  });

  test('an unknown model is refused before it is counted or queued', async () => {
    const gigaam = engine('gigaam', 'x');
    const service = createSpeechService({ engines: [gigaam] });
    await expect(service.run({ file: 'a', model: 'parakeet', source: 'openai' })).rejects.toThrow(
      UnknownModelError,
    );
    expect(gigaam.calls).toHaveLength(0);
    expect(service.stats().byModel).toEqual({});
  });

  test('+speakers in the name runs the analysis', async () => {
    const asked: unknown[] = [];
    const service = createSpeechService({
      engines: [engine('gigaam', 'x')],
      analyze: async (_file, segments, options) => {
        asked.push(options);
        return { segments, speakers: [], events: [] };
      },
    });
    await service.run({ file: 'a', model: 'gigaam', source: 'openai' });
    await service.run({ file: 'a', model: 'gigaam+speakers', source: 'openai' });
    expect(asked).toEqual([{ speakers: true, events: false }]);
  });
});

import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildCorrectionMessages,
  correctSegments,
  createLlmRefiner,
  parseCorrectionReply,
  parseDictionary,
  resolvePreciseConfig,
} from '../src/stt/llmCorrect.js';
import type { SpeechSegment } from '../src/types.js';

const SEGMENTS: SpeechSegment[] = [
  { start: 0, end: 2, text: 'В Клоде всё нормально.' },
  { start: 2, end: 4, text: 'Так, по НСП.' },
  { start: 5, end: 6, text: 'Пока.' },
];

/** A chat endpoint that upper-cases every numbered line and records the requests */
function fakeLlm(reply?: (lines: string[]) => string) {
  const requests: Array<{ url: string; body: any; headers: Headers }> = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    requests.push({ url, body, headers: new Headers(init.headers) });
    const lines = String(body.messages[1].content).split('\n');
    const content = reply ? reply(lines) : lines.map((l) => l.toUpperCase()).join('\n');
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }));
  }) as unknown as typeof globalThis.fetch;
  return { fetch, requests };
}

describe('buildCorrectionMessages', () => {
  test('numbers the lines and lists the dictionary', () => {
    const [system, user] = buildCorrectionMessages(['раз', 'два'], ['Claude', 'MCP']);
    expect(user.content).toBe('1: раз\n2: два');
    expect(system.content).toContain('Claude, MCP');
  });

  test('no dictionary line without terms', () => {
    const [system] = buildCorrectionMessages(['раз']);
    expect(system.content).not.toContain('spelled correctly');
  });
});

describe('parseCorrectionReply', () => {
  test('takes lines by number and keeps the original where the model said nothing', () => {
    const fixed = parseCorrectionReply(
      '2: Так, по MCP.\n1. В Claude всё нормально.\nчушь\n7: лишнее',
      ['a', 'b', 'c'],
    );
    expect(fixed).toEqual(['В Claude всё нормально.', 'Так, по MCP.', 'c']);
  });

  test('an empty answer for a line keeps the line', () => {
    expect(parseCorrectionReply('1:', ['a'])).toEqual(['a']);
  });
});

describe('parseDictionary', () => {
  test('one term per line, comments and blanks skipped', () => {
    expect(parseDictionary('# team\nНастя\n\nClaude  # model\n')).toEqual(['Настя', 'Claude']);
  });
});

describe('correctSegments', () => {
  test('keeps timing, replaces text, batches requests', async () => {
    const llm = fakeLlm();
    const out = await correctSegments(SEGMENTS, {
      baseUrl: 'http://llm.test/v1/',
      model: 'gpt',
      apiKey: 'k',
      batchSize: 2,
      fetch: llm.fetch,
    });
    expect(out.map((s) => s.text)).toEqual(['В КЛОДЕ ВСЁ НОРМАЛЬНО.', 'ТАК, ПО НСП.', 'ПОКА.']);
    expect(out.map((s) => [s.start, s.end])).toEqual([
      [0, 2],
      [2, 4],
      [5, 6],
    ]);
    expect(llm.requests).toHaveLength(2);
    expect(llm.requests[0].url).toBe('http://llm.test/v1/chat/completions');
    expect(llm.requests[0].body).toMatchObject({ model: 'gpt', temperature: 0 });
    expect(llm.requests[0].headers.get('authorization')).toBe('Bearer k');
  });

  test('an LLM error is reported with its status', async () => {
    const fetch = (async () =>
      new Response('nope', { status: 502 })) as unknown as typeof globalThis.fetch;
    await expect(
      correctSegments(SEGMENTS, { baseUrl: 'http://llm.test', model: 'm', fetch }),
    ).rejects.toThrow('LLM correction failed: 502 nope');
  });
});

describe('resolvePreciseConfig', () => {
  test('flags win over env; nothing without url and model', () => {
    const env = { BRFLY_LLM_BASE_URL: 'http://env/v1', BRFLY_LLM_MODEL: 'env-model' };
    expect(resolvePreciseConfig({}, {})).toBeUndefined();
    expect(resolvePreciseConfig({ llmUrl: 'http://x/v1' }, {})).toBeUndefined();
    expect(resolvePreciseConfig({}, env)).toEqual({
      baseUrl: 'http://env/v1',
      model: 'env-model',
      apiKey: undefined,
      dict: undefined,
    });
    expect(resolvePreciseConfig({ llmModel: 'flag', dict: 'd.txt' }, env)).toMatchObject({
      model: 'flag',
      dict: 'd.txt',
    });
  });

  test('createLlmRefiner reads the dictionary file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'brfly-dict-'));
    try {
      const dict = join(dir, 'dict.txt');
      await writeFile(dict, 'Claude\nMCP\n');
      const seen: string[] = [];
      const original = globalThis.fetch;
      globalThis.fetch = fakeLlm((lines) => {
        seen.push(...lines);
        return lines.join('\n');
      }).fetch;
      try {
        const refine = await createLlmRefiner({ baseUrl: 'http://llm.test', model: 'm', dict });
        expect((await refine(SEGMENTS)).map((s) => s.text)).toEqual(SEGMENTS.map((s) => s.text));
      } finally {
        globalThis.fetch = original;
      }
      expect(seen).toHaveLength(3);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

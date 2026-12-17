import { describe, expect, test } from 'bun:test';
import { litellmModelList, mcpHttpConfig } from '../src/server/banner.js';
import {
  describeRequest,
  formatDuration,
  formatEvent,
  formatRequestLine,
  maskSecrets,
  stripAnsi,
} from '../src/server/logger.js';

const at = new Date('2026-12-17T10:20:30');

describe('request log', () => {
  test('says what a request did', () => {
    expect(
      describeRequest({
        method: 'POST',
        path: '/mcp',
        status: 200,
        ms: 1,
        tool: 'transcribe',
        toolArgs: { path: '/a.ogg', format: 'srt' },
      }),
    ).toBe('mcp transcribe {path:/a.ogg,format:srt}');
    expect(
      describeRequest({ method: 'POST', path: '/mcp', status: 200, ms: 1, tool: 'tools/list' }),
    ).toBe('mcp tools/list');
    expect(
      describeRequest({
        method: 'POST',
        path: '/v1/audio/transcriptions',
        status: 200,
        ms: 1,
        model: 'gigaam-precise',
        file: 'call.mp3',
        bytes: 3 * 1024 * 1024,
      }),
    ).toBe('transcribe gigaam-precise call.mp3 3.0 MB');
    expect(describeRequest({ method: 'GET', path: '/v1/models', status: 200, ms: 1 })).toBe(
      '/v1/models',
    );
  });

  test('a full line: time, method, what, status, time, audio, ×realtime, queue', () => {
    const line = stripAnsi(
      formatRequestLine(
        {
          method: 'POST',
          path: '/v1/audio/transcriptions',
          status: 200,
          ms: 65_000,
          queuedMs: 5_000,
          model: 'gigaam:v4',
          file: 'meeting.mp3',
          bytes: 50 * 1024 * 1024,
          audioSeconds: 3600,
        },
        40,
        at,
      ),
    );
    expect(line).toBe(
      '10:20:30 POST   transcribe gigaam:v4 meeting.mp3 50.0 MB 200  1m05s  3600.0s audio · ×60 · queued 5.0s',
    );
  });

  test('keys never reach the log', () => {
    expect(maskSecrets('/mcp/auth/abc123')).toBe('/mcp/auth/…');
    expect(maskSecrets('/x?key=abc&api_key=def')).toBe('/x?key=…&api_key=…');
  });

  test('durations', () => {
    expect(formatDuration(12)).toBe('12ms');
    expect(formatDuration(1500)).toBe('1.5s');
    expect(formatDuration(125_000)).toBe('2m05s');
  });

  test('events', () => {
    expect(stripAnsi(formatEvent('started', ['v1', '', 'pid 1'], at))).toBe(
      '10:20:30 started v1 · pid 1',
    );
  });
});

describe('banner snippets', () => {
  test('MCP config sends the key as a header, never in the URL', () => {
    expect(mcpHttpConfig('http://127.0.0.1:8765', 'k')).toEqual({
      mcpServers: {
        brfly: {
          type: 'http',
          url: 'http://127.0.0.1:8765/mcp',
          headers: { Authorization: 'Bearer k' },
        },
      },
    });
  });

  test('LiteLLM model_list per served model', () => {
    const yaml = litellmModelList('http://m1:8765', ['gigaam', 'gigaam-precise', 'whisper:turbo']);
    expect(yaml).toContain('  - model_name: gigaam\n');
    expect(yaml).toContain('      model: openai/gigaam-precise\n');
    expect(yaml).toContain('      api_base: http://m1:8765/v1\n');
    expect(yaml).toContain('      model: openai/whisper:turbo\n');
    expect(yaml).toContain('mode: audio_transcription');
  });
});

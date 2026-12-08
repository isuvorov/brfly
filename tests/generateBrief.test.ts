import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildPrompt,
  chunkTranscript,
  cleanTranscript,
  formatSrtForPrompt,
  parseBriefJson,
  repairJsonString,
  rerenderBrief,
} from '../src/brief/generateBrief.js';
import {
  buildSlackText,
  escapeJsString,
  formatShortTime,
  renderBriefHtml,
  renderBriefMarkdown,
  srtTimecodeEndToSeconds,
  srtTimecodeToSeconds,
} from '../src/brief/renderBrief.js';
import {
  BRIEF_PROMPTS,
  CHUNK_SUMMARY_PROMPT,
  ollamaModelSlug,
  parseOllamaModels,
} from '../src/config.js';
import type { BriefData, BriefStyle, SpriteSheetInfo, SrtBlock } from '../src/types.js';

const makeBriefData = (overrides?: Partial<BriefData>): BriefData => ({
  title: 'Test Title',
  summary: 'This is a test summary.',
  ...overrides,
  meta: {
    style: 'structured',
    lang: 'en',
    ollamaModel: 'llama3:8b',
    whisperModel: 'large-v3',
    generatedAt: '2025-01-01T00:00:00.000Z',
    ...overrides?.meta,
  },
});

describe('buildPrompt', () => {
  test('replaces {{transcript}} placeholder', () => {
    const result = buildPrompt('short', 'Hello world', 'ru');
    expect(result.user).toContain('Hello world');
    expect(result.user).not.toContain('{{transcript}}');
  });

  test('replaces {{lang}} in system prompt', () => {
    const result = buildPrompt('short', 'Hello', 'ru');
    expect(result.system).toContain('Russian');
    expect(result.system).not.toContain('{{lang}}');
  });

  test('replaces {{lang}} in user prompt', () => {
    const result = buildPrompt('short', 'Hello', 'ru');
    expect(result.user).toContain('Russian');
    expect(result.user).not.toContain('{{lang}}');
  });

  test('system prompt instructs JSON output', () => {
    const result = buildPrompt('short', 'Hello', 'en');
    expect(result.system).toContain('JSON');
  });

  test('user prompt mentions JSON format', () => {
    const result = buildPrompt('structured', 'Hello', 'en');
    expect(result.user).toContain('JSON');
  });

  test('uses lang code as fallback for unknown languages', () => {
    const result = buildPrompt('short', 'Hello', 'xx');
    expect(result.system).toContain('xx');
  });

  test('truncates long transcripts', () => {
    const longText = 'x'.repeat(30000);
    const result = buildPrompt('short', longText, 'en');
    expect(result.user).toContain('[...transcript truncated...]');
    expect(result.user.length).toBeLessThan(longText.length);
  });

  test('uses custom prompt when provided', () => {
    const custom = 'Summarize this: {{transcript}}';
    const result = buildPrompt('short', 'Hello', 'en', custom);
    expect(result.user).toBe('Summarize this: Hello');
  });

  test('preserves system prompt with custom user prompt', () => {
    const result = buildPrompt('structured', 'text', 'en', 'Custom: {{transcript}}');
    expect(result.system).toContain('English');
  });

  test('cleans transcript before building prompt', () => {
    const transcript = 'Hello\n[MUSIC]\nWorld\nWorld\n[BLANK_AUDIO]\n(inaudible)';
    const result = buildPrompt('short', transcript, 'en');
    expect(result.user).toContain('Hello');
    expect(result.user).toContain('World');
    expect(result.user).not.toContain('[MUSIC]');
    expect(result.user).not.toContain('[BLANK_AUDIO]');
    expect(result.user).not.toContain('(inaudible)');
  });
});

describe('repairJsonString', () => {
  test('extracts JSON between first { and last }', () => {
    const raw = 'Here is the JSON: {"title": "T", "summary": "S"} hope this helps';
    const result = repairJsonString(raw);
    expect(result).toBe('{"title": "T", "summary": "S"}');
  });

  test('removes trailing commas before }', () => {
    const raw = '{"title": "T", "summary": "S",}';
    expect(JSON.parse(repairJsonString(raw))).toEqual({ title: 'T', summary: 'S' });
  });

  test('removes trailing commas before ]', () => {
    const raw = '{"title": "T", "summary": "S", "keyPoints": ["a", "b",]}';
    expect(JSON.parse(repairJsonString(raw))).toEqual({
      title: 'T',
      summary: 'S',
      keyPoints: ['a', 'b'],
    });
  });

  test('replaces single quotes when no double quotes', () => {
    const raw = "{'title': 'T', 'summary': 'S'}";
    expect(JSON.parse(repairJsonString(raw))).toEqual({ title: 'T', summary: 'S' });
  });

  test('strips markdown code fences', () => {
    const raw = '```json\n{"title": "T", "summary": "S"}\n```';
    expect(JSON.parse(repairJsonString(raw))).toEqual({ title: 'T', summary: 'S' });
  });
});

describe('parseBriefJson', () => {
  test('parses valid JSON with title and summary', () => {
    const raw = '{"title": "Test", "summary": "A summary."}';
    const result = parseBriefJson(raw);
    expect(result.title).toBe('Test');
    expect(result.summary).toBe('A summary.');
  });

  test('parses JSON with keyPoints', () => {
    const raw = '{"title": "T", "summary": "S", "keyPoints": ["a", "b"]}';
    const result = parseBriefJson(raw);
    expect(result.keyPoints).toEqual(['a', 'b']);
  });

  test('parses JSON with actionItems', () => {
    const raw = '{"title": "T", "summary": "S", "keyPoints": ["a"], "actionItems": ["do x"]}';
    const result = parseBriefJson(raw);
    expect(result.actionItems).toEqual(['do x']);
  });

  test('strips markdown code fences', () => {
    const raw = '```json\n{"title": "T", "summary": "S"}\n```';
    const result = parseBriefJson(raw);
    expect(result.title).toBe('T');
  });

  test('strips code fences without json label', () => {
    const raw = '```\n{"title": "T", "summary": "S"}\n```';
    const result = parseBriefJson(raw);
    expect(result.title).toBe('T');
  });

  test('throws on missing title', () => {
    expect(() => parseBriefJson('{"summary": "S"}')).toThrow('title');
  });

  test('throws on missing summary', () => {
    expect(() => parseBriefJson('{"title": "T"}')).toThrow('summary');
  });

  test('throws on invalid keyPoints type', () => {
    expect(() =>
      parseBriefJson('{"title": "T", "summary": "S", "keyPoints": "not array"}'),
    ).toThrow('keyPoints');
  });

  test('throws on invalid actionItems type', () => {
    expect(() => parseBriefJson('{"title": "T", "summary": "S", "actionItems": 123}')).toThrow(
      'actionItems',
    );
  });

  test('throws on invalid JSON', () => {
    expect(() => parseBriefJson('not json at all without braces')).toThrow();
  });

  test('parses JSON with trailing commas', () => {
    const raw = '{"title": "T", "summary": "S", "keyPoints": ["a",],}';
    const result = parseBriefJson(raw);
    expect(result.title).toBe('T');
    expect(result.keyPoints).toEqual(['a']);
  });

  test('parses JSON wrapped in extra text', () => {
    const raw = 'Here is the result:\n{"title": "T", "summary": "S"}\nDone!';
    const result = parseBriefJson(raw);
    expect(result.title).toBe('T');
  });

  test('parses timestamped key points', () => {
    const raw =
      '{"title": "T", "summary": "S", "keyPoints": [{"text": "Point A", "timestamp": "2:15"}, "Plain point"]}';
    const result = parseBriefJson(raw);
    expect(result.keyPoints).toEqual([{ text: 'Point A', timestamp: '2:15' }, 'Plain point']);
  });

  test('parses meeting style fields', () => {
    const raw =
      '{"title": "T", "summary": "S", "participants": ["Alice"], "decisions": ["Use X"], "followUps": ["Review Y"]}';
    const result = parseBriefJson(raw);
    expect(result.participants).toEqual(['Alice']);
    expect(result.decisions).toEqual(['Use X']);
    expect(result.followUps).toEqual(['Review Y']);
  });

  test('parses lecture style fields', () => {
    const raw =
      '{"title": "T", "summary": "S", "outline": [{"heading": "Intro", "timestamp": "0:00", "subpoints": ["A", "B"]}], "definitions": [{"term": "ML", "definition": "Machine Learning"}]}';
    const result = parseBriefJson(raw);
    expect(result.outline).toEqual([
      { heading: 'Intro', timestamp: '0:00', subpoints: ['A', 'B'] },
    ]);
    expect(result.definitions).toEqual([{ term: 'ML', definition: 'Machine Learning' }]);
  });

  test('parses tags array', () => {
    const raw = '{"title": "T", "summary": "S", "tags": ["planning", "design"]}';
    const result = parseBriefJson(raw);
    expect(result.tags).toEqual(['planning', 'design']);
  });

  test('normalizes tags to lowercase and trims whitespace', () => {
    const raw = '{"title": "T", "summary": "S", "tags": ["Planning", " DESIGN ", "Review"]}';
    const result = parseBriefJson(raw);
    expect(result.tags).toEqual(['planning', 'design', 'review']);
  });

  test('filters out empty tags', () => {
    const raw = '{"title": "T", "summary": "S", "tags": ["planning", "", " "]}';
    const result = parseBriefJson(raw);
    expect(result.tags).toEqual(['planning']);
  });

  test('works without tags field (backward compatibility)', () => {
    const raw = '{"title": "T", "summary": "S"}';
    const result = parseBriefJson(raw);
    expect(result.tags).toBeUndefined();
  });

  test('ignores non-array tags field', () => {
    const raw = '{"title": "T", "summary": "S", "tags": "not-an-array"}';
    const result = parseBriefJson(raw);
    expect(result.tags).toBeUndefined();
  });

  test('unwraps meeting_summary wrapper', () => {
    const raw = '{"meeting_summary": {"title": "Meeting", "summary": "S", "keyPoints": ["a"]}}';
    const result = parseBriefJson(raw);
    expect(result.title).toBe('Meeting');
    expect(result.summary).toBe('S');
    expect(result.keyPoints).toEqual(['a']);
  });

  test('unwraps single-key wrapper with title inside', () => {
    const raw = '{"brief_output": {"title": "T", "summary": "S"}}';
    const result = parseBriefJson(raw);
    expect(result.title).toBe('T');
  });

  test('normalizes snake_case keys', () => {
    const raw =
      '{"title": "T", "summary": "S", "key_points": ["a"], "action_items": ["b"], "follow_ups": ["c"]}';
    const result = parseBriefJson(raw);
    expect(result.keyPoints).toEqual(['a']);
    expect(result.actionItems).toEqual(['b']);
    expect(result.followUps).toEqual(['c']);
  });

  test('normalizes topics array to keyPoints', () => {
    const raw = '{"title": "T", "summary": "S", "topics": [{"topic": "Auth"}, {"topic": "DB"}]}';
    const result = parseBriefJson(raw);
    expect(result.keyPoints).toEqual(['Auth', 'DB']);
  });

  test('uses description as fallback for summary', () => {
    const raw = '{"title": "T", "description": "Desc text"}';
    const result = parseBriefJson(raw);
    expect(result.summary).toBe('Desc text');
  });
});

describe('cleanTranscript', () => {
  test('removes [MUSIC] lines', () => {
    expect(cleanTranscript('Hello\n[MUSIC]\nWorld')).toBe('Hello\nWorld');
  });

  test('removes [BLANK_AUDIO] lines', () => {
    expect(cleanTranscript('Hello\n[BLANK_AUDIO]\nWorld')).toBe('Hello\nWorld');
  });

  test('removes (inaudible) lines', () => {
    expect(cleanTranscript('Hello\n(inaudible)\nWorld')).toBe('Hello\nWorld');
  });

  test('deduplicates consecutive identical lines', () => {
    expect(cleanTranscript('Hello\nHello\nWorld')).toBe('Hello\nWorld');
  });

  test('collapses multiple spaces', () => {
    expect(cleanTranscript('Hello   world')).toBe('Hello world');
  });

  test('trims and removes empty lines', () => {
    expect(cleanTranscript('  Hello  \n\n\n  World  ')).toBe('Hello\nWorld');
  });

  test('preserves non-duplicate lines', () => {
    expect(cleanTranscript('A\nB\nA')).toBe('A\nB\nA');
  });
});

describe('formatSrtForPrompt', () => {
  test('converts SRT blocks to [MM:SS] format', () => {
    const blocks: SrtBlock[] = [
      { timecode: '00:00:01,000 --> 00:00:05,000', text: 'Hello world' },
      { timecode: '00:01:23,456 --> 00:01:28,000', text: 'Second line' },
    ];
    const result = formatSrtForPrompt(blocks);
    expect(result).toBe('[0:01] Hello world\n[1:23] Second line');
  });

  test('includes hours when present', () => {
    const blocks: SrtBlock[] = [{ timecode: '01:02:03,000 --> 01:02:10,000', text: 'Late' }];
    const result = formatSrtForPrompt(blocks);
    expect(result).toBe('[1:02:03] Late');
  });

  test('returns empty string for empty blocks', () => {
    expect(formatSrtForPrompt([])).toBe('');
  });
});

describe('chunkTranscript', () => {
  test('returns single chunk for short text', () => {
    const text = 'Hello world';
    expect(chunkTranscript(text)).toEqual([text]);
  });

  test('splits long text into multiple chunks', () => {
    const line = `${'x'.repeat(100)}\n`;
    const text = line.repeat(300); // 30300 chars
    const chunks = chunkTranscript(text, 10000);
    expect(chunks.length).toBeGreaterThan(1);
    // All text should be preserved
    const reassembled = chunks.join('\n');
    expect(reassembled.length).toBeGreaterThanOrEqual(text.length - chunks.length);
  });

  test('splits on line boundaries', () => {
    const text = 'Line 1\nLine 2\nLine 3\nLine 4\nLine 5';
    const chunks = chunkTranscript(text, 15);
    for (const chunk of chunks) {
      expect(chunk).not.toMatch(/\n$/); // No trailing newline from split
    }
  });

  test('handles text without newlines', () => {
    const text = 'a'.repeat(100);
    const chunks = chunkTranscript(text, 30);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join('')).toBe(text);
  });
});

describe('parseOllamaModels', () => {
  test('parses comma-separated models', () => {
    expect(parseOllamaModels('gemma3:12b,qwen2.5:14b,llama3:8b')).toEqual([
      'gemma3:12b',
      'qwen2.5:14b',
      'llama3:8b',
    ]);
  });

  test('trims whitespace', () => {
    expect(parseOllamaModels('gemma3:12b , llama3:8b')).toEqual(['gemma3:12b', 'llama3:8b']);
  });

  test('handles single model', () => {
    expect(parseOllamaModels('llama3:8b')).toEqual(['llama3:8b']);
  });

  test('filters empty entries', () => {
    expect(parseOllamaModels('llama3:8b,,gemma3:12b')).toEqual(['llama3:8b', 'gemma3:12b']);
  });
});

describe('ollamaModelSlug', () => {
  test('replaces colon with dash', () => {
    expect(ollamaModelSlug('llama3:8b')).toBe('llama3-8b');
  });

  test('replaces slash with dash', () => {
    expect(ollamaModelSlug('org/model:tag')).toBe('org-model-tag');
  });

  test('handles model without special chars', () => {
    expect(ollamaModelSlug('gemma3')).toBe('gemma3');
  });
});

describe('renderBriefMarkdown', () => {
  test('renders title as h1', () => {
    const md = renderBriefMarkdown(makeBriefData(), [], null, null, [], '/out');
    expect(md).toContain('# Test Title');
  });

  test('renders summary paragraph', () => {
    const md = renderBriefMarkdown(makeBriefData(), [], null, null, [], '/out');
    expect(md).toContain('This is a test summary.');
  });

  test('renders metadata line', () => {
    const md = renderBriefMarkdown(
      makeBriefData({
        meta: {
          style: 'structured',
          lang: 'en',
          ollamaModel: 'llama3:8b',
          whisperModel: 'large-v3',
          generatedAt: '2025-01-01',
          durationSeconds: 600,
          wordCount: 1500,
        },
      }),
      [],
      null,
      null,
      [],
      '/out',
    );
    expect(md).toContain('Duration: 10m 0s');
    expect(md).toContain('Words: 1500');
    expect(md).toContain('Style: structured');
  });

  test('renders key points as bullet list', () => {
    const md = renderBriefMarkdown(
      makeBriefData({ keyPoints: ['Point A', 'Point B'] }),
      [],
      null,
      null,
      [],
      '/out',
    );
    expect(md).toContain('## Key Points');
    expect(md).toContain('- Point A');
    expect(md).toContain('- Point B');
  });

  test('renders timestamped key points', () => {
    const md = renderBriefMarkdown(
      makeBriefData({ keyPoints: [{ text: 'Point A', timestamp: '2:15' }, 'Plain'] }),
      [],
      null,
      null,
      [],
      '/out',
    );
    expect(md).toContain('- [2:15] Point A');
    expect(md).toContain('- Plain');
  });

  test('renders action items as bullet list', () => {
    const md = renderBriefMarkdown(
      makeBriefData({ actionItems: ['Do X', 'Do Y'] }),
      [],
      null,
      null,
      [],
      '/out',
    );
    expect(md).toContain('## Action Items');
    expect(md).toContain('- Do X');
    expect(md).toContain('- Do Y');
  });

  test('renders meeting sections', () => {
    const md = renderBriefMarkdown(
      makeBriefData({ participants: ['Alice'], decisions: ['Use X'], followUps: ['Check Y'] }),
      [],
      null,
      null,
      [],
      '/out',
    );
    expect(md).toContain('## Participants');
    expect(md).toContain('- Alice');
    expect(md).toContain('## Decisions');
    expect(md).toContain('- Use X');
    expect(md).toContain('## Follow-ups');
    expect(md).toContain('- Check Y');
  });

  test('renders lecture sections', () => {
    const md = renderBriefMarkdown(
      makeBriefData({
        outline: [{ heading: 'Intro', timestamp: '0:00', subpoints: ['A', 'B'] }],
        definitions: [{ term: 'ML', definition: 'Machine Learning' }],
      }),
      [],
      null,
      null,
      [],
      '/out',
    );
    expect(md).toContain('## Outline');
    expect(md).toContain('### Intro [0:00]');
    expect(md).toContain('  - A');
    expect(md).toContain('## Definitions');
    expect(md).toContain('**ML**: Machine Learning');
  });

  test('omits key points section when empty', () => {
    const md = renderBriefMarkdown(
      makeBriefData({ keyPoints: undefined }),
      [],
      null,
      null,
      [],
      '/out',
    );
    expect(md).not.toContain('## Key Points');
  });

  test('omits action items section when empty', () => {
    const md = renderBriefMarkdown(
      makeBriefData({ actionItems: undefined }),
      [],
      null,
      null,
      [],
      '/out',
    );
    expect(md).not.toContain('## Action Items');
  });

  test('includes frame images with relative paths', () => {
    const frames = ['/out/test_00m00s.png', '/out/test_01m30s.png'];
    const md = renderBriefMarkdown(makeBriefData(), frames, null, null, [], '/out');
    expect(md).toContain('## Frames');
    expect(md).toContain('![test_00m00s](test_00m00s.png)');
    expect(md).toContain('![test_01m30s](test_01m30s.png)');
  });

  test('includes SRT link when srtFile given but no blocks', () => {
    const md = renderBriefMarkdown(makeBriefData(), [], '/out/test.large-v3.srt', null, [], '/out');
    expect(md).toContain('## Subtitles');
    expect(md).toContain('[test.large-v3.srt](test.large-v3.srt)');
  });

  test('renders inline subtitles from srtBlocks', () => {
    const blocks: SrtBlock[] = [
      { timecode: '00:00:01,000 --> 00:00:05,000', text: 'Hello world' },
      { timecode: '00:01:23,456 --> 00:01:28,000', text: 'Second line' },
    ];
    const md = renderBriefMarkdown(makeBriefData(), [], '/out/test.srt', null, blocks, '/out');
    expect(md).toContain('## Subtitles');
    expect(md).toContain('[0:01] Hello world');
    expect(md).toContain('[1:23] Second line');
  });

  test('omits frames section when no frames', () => {
    const md = renderBriefMarkdown(makeBriefData(), [], null, null, [], '/out');
    expect(md).not.toContain('## Frames');
  });

  test('omits subtitles section when no SRT', () => {
    const md = renderBriefMarkdown(makeBriefData(), [], null, null, [], '/out');
    expect(md).not.toContain('## Subtitles');
  });
});

describe('renderBriefHtml', () => {
  test('renders valid HTML with doctype', () => {
    const html = renderBriefHtml(makeBriefData(), [], null, null, [], '/out');
    expect(html).toStartWith('<!DOCTYPE html>');
    expect(html).toContain('</html>');
  });

  test('renders title in h1 and page title', () => {
    const html = renderBriefHtml(makeBriefData(), [], null, null, [], '/out');
    expect(html).toContain('<h1>Test Title</h1>');
    expect(html).toContain('<title>Test Title</title>');
  });

  test('renders summary in paragraph', () => {
    const html = renderBriefHtml(makeBriefData(), [], null, null, [], '/out');
    expect(html).toContain('<p>This is a test summary.</p>');
  });

  test('renders key points as list items', () => {
    const html = renderBriefHtml(
      makeBriefData({ keyPoints: ['Point A'] }),
      [],
      null,
      null,
      [],
      '/out',
    );
    expect(html).toContain('Key Points</h2>');
    expect(html).toContain('<li>Point A</li>');
  });

  test('renders action items as list items', () => {
    const html = renderBriefHtml(
      makeBriefData({ actionItems: ['Do X'] }),
      [],
      null,
      null,
      [],
      '/out',
    );
    expect(html).toContain('Action Items</h2>');
    expect(html).toContain('<li>Do X</li>');
  });

  test('does not render frames section in main content', () => {
    const html = renderBriefHtml(makeBriefData(), ['/out/frame.png'], null, null, [], '/out');
    expect(html).not.toContain('Frames</h2>');
    expect(html).not.toContain('<img src="frame.png" alt="frame">');
  });

  test('renders SRT download link in sidebar when srtFile given', () => {
    const html = renderBriefHtml(makeBriefData(), [], '/out/test.srt', null, [], '/out');
    expect(html).toContain('class="sidebar"');
    expect(html).toContain('test.srt');
  });

  test('renders audio player when mp3File provided with srtBlocks', () => {
    const blocks: SrtBlock[] = [{ timecode: '00:00:01,000 --> 00:00:05,000', text: 'Hello' }];
    const html = renderBriefHtml(makeBriefData(), [], null, '/out/test.mp3', blocks, '/out');
    expect(html).toContain('<audio id="player"');
    expect(html).toContain('src="test.mp3"');
  });

  test('renders inline subtitles with clickable timestamps', () => {
    const blocks: SrtBlock[] = [
      { timecode: '00:00:01,000 --> 00:00:05,000', text: 'First line' },
      { timecode: '00:01:23,456 --> 00:01:28,000', text: 'Second line' },
    ];
    const html = renderBriefHtml(makeBriefData(), [], null, '/out/test.mp3', blocks, '/out');
    expect(html).toContain('[0:01]');
    expect(html).toContain('[1:23]');
    expect(html).toContain('First line');
    expect(html).toContain('Second line');
    expect(html).toContain('onclick="seek(');
    expect(html).toContain('<script>');
  });

  test('renders timestamps without seek onclick when no mp3', () => {
    const blocks: SrtBlock[] = [{ timecode: '00:00:10,000 --> 00:00:15,000', text: 'Some text' }];
    const html = renderBriefHtml(makeBriefData(), [], null, null, blocks, '/out');
    expect(html).toContain('[0:10]');
    expect(html).toContain('Some text');
    expect(html).not.toContain('onclick="seek(');
    expect(html).toContain('<script>');
  });

  test('renders SRT download link in sidebar alongside inline subtitles', () => {
    const blocks: SrtBlock[] = [{ timecode: '00:00:01,000 --> 00:00:05,000', text: 'Hello' }];
    const html = renderBriefHtml(
      makeBriefData(),
      [],
      '/out/test.srt',
      '/out/test.mp3',
      blocks,
      '/out',
    );
    expect(html).toContain('class="sidebar"');
    expect(html).toContain('test.srt');
  });

  test('escapes HTML entities in title', () => {
    const data = makeBriefData({ title: 'Test <script>alert("xss")</script>' });
    const html = renderBriefHtml(data, [], null, null, [], '/out');
    expect(html).toContain('<h1>Test &lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;</h1>');
  });

  test('includes embedded CSS', () => {
    const html = renderBriefHtml(makeBriefData(), [], null, null, [], '/out');
    expect(html).toContain('<style>');
  });

  test('includes meta information', () => {
    const html = renderBriefHtml(makeBriefData(), [], null, null, [], '/out');
    expect(html).toContain('llama3:8b');
    expect(html).toContain('large-v3');
    expect(html).toContain('structured');
  });

  test('uses CSS custom properties for theming', () => {
    const html = renderBriefHtml(makeBriefData(), [], null, null, [], '/out');
    expect(html).toContain('--bg');
    expect(html).toContain('--text');
    expect(html).toContain(':root.dark');
    expect(html).toContain('prefers-color-scheme: dark');
  });

  test('renders duration and word count in meta', () => {
    const html = renderBriefHtml(
      makeBriefData({
        meta: {
          style: 'structured',
          lang: 'en',
          ollamaModel: 'llama3:8b',
          whisperModel: 'large-v3',
          generatedAt: '2025-01-01',
          durationSeconds: 3660,
          wordCount: 5000,
        },
      }),
      [],
      null,
      null,
      [],
      '/out',
    );
    expect(html).toContain('1h 1m');
    expect(html).toContain('5000 words');
  });

  test('renders sidebar with navigation when multiple sections', () => {
    const html = renderBriefHtml(
      makeBriefData({ keyPoints: ['A'], actionItems: ['B'] }),
      [],
      null,
      null,
      [],
      '/out',
    );
    expect(html).toContain('class="sidebar"');
    expect(html).toContain('href="#key-points"');
    expect(html).toContain('href="#action-items"');
  });

  test('renders h2 elements with id attributes', () => {
    const html = renderBriefHtml(makeBriefData({ keyPoints: ['A'] }), [], null, null, [], '/out');
    expect(html).toContain('id="key-points"');
  });

  test('renders timestamped key points with clickable links', () => {
    const blocks: SrtBlock[] = [{ timecode: '00:00:01,000 --> 00:00:05,000', text: 'Hello' }];
    const html = renderBriefHtml(
      makeBriefData({
        keyPoints: [{ text: 'Point A', timestamp: '2:15' }, 'Plain point'],
      }),
      [],
      null,
      '/out/test.mp3',
      blocks,
      '/out',
    );
    expect(html).toContain('[2:15]');
    expect(html).toContain('Point A');
    expect(html).toContain('onclick="seek(135)');
    expect(html).toContain('Plain point');
  });

  test('renders meeting style sections', () => {
    const html = renderBriefHtml(
      makeBriefData({
        participants: ['Alice', 'Bob'],
        decisions: ['Use framework X'],
        followUps: ['Review next week'],
      }),
      [],
      null,
      null,
      [],
      '/out',
    );
    expect(html).toContain('Participants</h2>');
    expect(html).toContain('<li>Alice</li>');
    expect(html).toContain('Decisions</h2>');
    expect(html).toContain('<li>Use framework X</li>');
    expect(html).toContain('Follow-ups</h2>');
    expect(html).toContain('<li>Review next week</li>');
  });

  test('renders lecture outline and definitions', () => {
    const html = renderBriefHtml(
      makeBriefData({
        outline: [{ heading: 'Introduction', timestamp: '0:30', subpoints: ['History', 'Basics'] }],
        definitions: [{ term: 'API', definition: 'Application Programming Interface' }],
      }),
      [],
      null,
      null,
      [],
      '/out',
    );
    expect(html).toContain('Outline</h2>');
    expect(html).toContain('Introduction</h3>');
    expect(html).toContain('[0:30]');
    expect(html).toContain('<li>History</li>');
    expect(html).toContain('Definitions</h2>');
    expect(html).toContain('<dt>API</dt>');
    expect(html).toContain('<dd>Application Programming Interface</dd>');
  });

  test('renders sidebar with theme toggle', () => {
    const html = renderBriefHtml(makeBriefData(), [], null, null, [], '/out');
    expect(html).toContain('class="sidebar"');
    expect(html).toContain('class="theme-toggle"');
    expect(html).toContain('toggleTheme()');
  });

  test('renders right panel with subtitles', () => {
    const blocks: SrtBlock[] = [{ timecode: '00:00:01,000 --> 00:00:05,000', text: 'Hello' }];
    const html = renderBriefHtml(makeBriefData(), [], null, '/out/test.mp3', blocks, '/out');
    expect(html).toContain('class="right-panel"');
    expect(html).toContain('class="subtitles-panel"');
    expect(html).toContain('Hello');
  });

  test('renders active frame when sprite sheet present', () => {
    const blocks: SrtBlock[] = [{ timecode: '00:00:01,000 --> 00:00:05,000', text: 'Hello' }];
    const html = renderBriefHtml(
      makeBriefData(),
      [],
      null,
      '/out/test.mp3',
      blocks,
      '/out',
      makeSpriteSheet(),
    );
    expect(html).toContain('id="active-frame"');
    expect(html).toContain('test_sprites.jpg');
    expect(html).toContain('openFullscreen()');
  });

  test('renders fullscreen overlay when sprite sheet present', () => {
    const blocks: SrtBlock[] = [{ timecode: '00:00:01,000 --> 00:00:05,000', text: 'Hello' }];
    const html = renderBriefHtml(
      makeBriefData(),
      [],
      null,
      '/out/test.mp3',
      blocks,
      '/out',
      makeSpriteSheet(),
    );
    expect(html).toContain('id="fullscreen-overlay"');
    expect(html).toContain('id="fullscreen-frame"');
    expect(html).toContain('id="fullscreen-caption"');
    expect(html).toContain('closeFullscreen()');
  });

  test('renders copy buttons in sidebar', () => {
    const html = renderBriefHtml(
      makeBriefData({ actionItems: ['Do X'] }),
      [],
      null,
      null,
      [],
      '/out',
    );
    expect(html).toContain('id="copy-report-btn"');
    expect(html).toContain('id="copy-actions-btn"');
    expect(html).toContain('copyReport()');
    expect(html).toContain('copyActions()');
  });

  test('renders no-right-panel class when no subtitles', () => {
    const html = renderBriefHtml(makeBriefData(), [], null, null, [], '/out');
    expect(html).toContain('class="no-right-panel"');
    expect(html).not.toContain('class="right-panel"');
  });

  test('embeds report text for copy', () => {
    const html = renderBriefHtml(makeBriefData(), [], null, null, [], '/out');
    expect(html).toContain('REPORT_TEXT');
    expect(html).toContain('Test Title');
  });

  test('includes responsive media query', () => {
    const html = renderBriefHtml(makeBriefData(), [], null, null, [], '/out');
    expect(html).toContain('@media (max-width: 768px)');
    expect(html).toContain('class="hamburger"');
  });

  test('renders multi-paragraph summary as separate <p> tags', () => {
    const html = renderBriefHtml(
      makeBriefData({ summary: 'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.' }),
      [],
      null,
      null,
      [],
      '/out',
    );
    expect(html).toContain('<p>First paragraph.</p>');
    expect(html).toContain('<p>Second paragraph.</p>');
    expect(html).toContain('<p>Third paragraph.</p>');
  });

  test('renders single-paragraph summary as single <p>', () => {
    const html = renderBriefHtml(
      makeBriefData({ summary: 'Just one paragraph.' }),
      [],
      null,
      null,
      [],
      '/out',
    );
    expect(html).toContain('<p>Just one paragraph.</p>');
  });

  test('renders copy-slack-btn and SLACK_TEXT', () => {
    const html = renderBriefHtml(makeBriefData(), [], null, null, [], '/out');
    expect(html).toContain('id="copy-slack-btn"');
    expect(html).toContain('copySlack()');
    expect(html).toContain('SLACK_TEXT');
  });
});

describe('buildSlackText', () => {
  test('wraps title in Slack bold markers', () => {
    const text = buildSlackText(makeBriefData());
    expect(text).toContain('*Test Title*');
  });

  test('includes summary text', () => {
    const text = buildSlackText(makeBriefData({ summary: 'A summary.' }));
    expect(text).toContain('A summary.');
  });

  test('renders multi-paragraph summary as separate paragraphs', () => {
    const text = buildSlackText(makeBriefData({ summary: 'Para one.\n\nPara two.' }));
    expect(text).toContain('Para one.\n\nPara two.');
  });

  test('includes key points without timestamps', () => {
    const text = buildSlackText(
      makeBriefData({
        keyPoints: [{ text: 'Point A', timestamp: '2:15' }, 'Point B'],
      }),
    );
    expect(text).toContain('Key Points');
    expect(text).toContain('\u2022 Point A');
    expect(text).toContain('\u2022 Point B');
    expect(text).not.toContain('2:15');
  });

  test('includes action items', () => {
    const text = buildSlackText(makeBriefData({ actionItems: ['Do X', 'Do Y'] }));
    expect(text).toContain('Action Items');
    expect(text).toContain('\u2022 Do X');
    expect(text).toContain('\u2022 Do Y');
  });

  test('includes meeting-style sections', () => {
    const text = buildSlackText(
      makeBriefData({
        participants: ['Alice'],
        decisions: ['Use X'],
        followUps: ['Check Y'],
      }),
    );
    expect(text).toContain('Participants');
    expect(text).toContain('\u2022 Alice');
    expect(text).toContain('Decisions');
    expect(text).toContain('\u2022 Use X');
    expect(text).toContain('Follow-ups');
    expect(text).toContain('\u2022 Check Y');
  });

  test('includes lecture-style sections', () => {
    const text = buildSlackText(
      makeBriefData({
        outline: [{ heading: 'Intro', timestamp: '0:00', subpoints: ['A', 'B'] }],
        definitions: [{ term: 'ML', definition: 'Machine Learning' }],
      }),
    );
    expect(text).toContain('Outline');
    expect(text).toContain('\u2022 Intro');
    expect(text).toContain('  \u2022 A');
    expect(text).toContain('Definitions');
    expect(text).toContain('*ML*: Machine Learning');
  });

  test('omits empty sections', () => {
    const text = buildSlackText(makeBriefData());
    expect(text).not.toContain('Key Points');
    expect(text).not.toContain('Action Items');
    expect(text).not.toContain('Participants');
  });
});

describe('srtTimecodeToSeconds', () => {
  test('parses simple timecode', () => {
    expect(srtTimecodeToSeconds('00:00:01,000 --> 00:00:05,000')).toBe(1);
  });

  test('parses minutes and seconds', () => {
    expect(srtTimecodeToSeconds('00:01:23,456 --> 00:01:28,000')).toBeCloseTo(83.456);
  });

  test('parses hours', () => {
    expect(srtTimecodeToSeconds('01:02:03,500 --> 01:02:10,000')).toBeCloseTo(3723.5);
  });

  test('returns 0 for invalid timecode', () => {
    expect(srtTimecodeToSeconds('invalid')).toBe(0);
  });
});

describe('formatShortTime', () => {
  test('formats seconds only', () => {
    expect(formatShortTime(5)).toBe('0:05');
  });

  test('formats minutes and seconds', () => {
    expect(formatShortTime(83)).toBe('1:23');
  });

  test('formats with leading zero on seconds', () => {
    expect(formatShortTime(60)).toBe('1:00');
  });

  test('formats hours', () => {
    expect(formatShortTime(3723)).toBe('1:02:03');
  });

  test('formats zero', () => {
    expect(formatShortTime(0)).toBe('0:00');
  });
});

const makeSpriteSheet = (overrides?: Partial<SpriteSheetInfo>): SpriteSheetInfo => ({
  filePath: '/out/test_sprites.jpg',
  frameCount: 100,
  thumbWidth: 160,
  thumbHeight: 90,
  cols: 10,
  rows: 10,
  duration: 250,
  ...overrides,
});

describe('srtTimecodeEndToSeconds', () => {
  test('parses end time from timecode', () => {
    expect(srtTimecodeEndToSeconds('00:00:01,000 --> 00:00:05,000')).toBe(5);
  });

  test('parses end time with minutes', () => {
    expect(srtTimecodeEndToSeconds('00:00:01,000 --> 00:01:28,000')).toBeCloseTo(88);
  });

  test('parses end time with hours', () => {
    expect(srtTimecodeEndToSeconds('00:00:01,000 --> 01:02:10,500')).toBeCloseTo(3730.5);
  });

  test('returns 0 for invalid timecode', () => {
    expect(srtTimecodeEndToSeconds('invalid')).toBe(0);
  });

  test('returns 0 for missing end part', () => {
    expect(srtTimecodeEndToSeconds('00:00:01,000')).toBe(0);
  });
});

describe('renderBriefHtml with spriteSheet', () => {
  test('renders rich player with seekbar when sprite sheet present', () => {
    const blocks: SrtBlock[] = [{ timecode: '00:00:01,000 --> 00:00:05,000', text: 'Hello' }];
    const html = renderBriefHtml(
      makeBriefData(),
      [],
      null,
      '/out/test.mp3',
      blocks,
      '/out',
      makeSpriteSheet(),
    );
    expect(html).toContain('id="seekbar"');
    expect(html).toContain('id="play-btn"');
    expect(html).toContain('id="thumb-preview"');
    expect(html).toContain('test_sprites.jpg');
  });

  test('renders data-time attributes on subtitle lines with sprite sheet', () => {
    const blocks: SrtBlock[] = [
      { timecode: '00:00:01,000 --> 00:00:05,000', text: 'Hello' },
      { timecode: '00:01:00,000 --> 00:01:10,000', text: 'World' },
    ];
    const html = renderBriefHtml(
      makeBriefData(),
      [],
      null,
      '/out/test.mp3',
      blocks,
      '/out',
      makeSpriteSheet(),
    );
    expect(html).toContain('data-time="1"');
    expect(html).toContain('data-time-end="5"');
    expect(html).toContain('data-time="60"');
    expect(html).toContain('data-time-end="70"');
    expect(html).toContain('class="sub-line"');
  });

  test('falls back to simple audio without sprite sheet', () => {
    const blocks: SrtBlock[] = [{ timecode: '00:00:01,000 --> 00:00:05,000', text: 'Hello' }];
    const html = renderBriefHtml(makeBriefData(), [], null, '/out/test.mp3', blocks, '/out', null);
    expect(html).toContain('<audio id="player" controls');
    expect(html).not.toContain('id="seekbar"');
    expect(html).not.toContain('id="play-btn"');
  });

  test('falls back to simple audio when no sprite sheet param', () => {
    const blocks: SrtBlock[] = [{ timecode: '00:00:01,000 --> 00:00:05,000', text: 'Hello' }];
    const html = renderBriefHtml(makeBriefData(), [], null, '/out/test.mp3', blocks, '/out');
    expect(html).toContain('<audio id="player" controls');
    expect(html).not.toContain('id="seekbar"');
  });

  test('renders sprite sheet background-size correctly', () => {
    const sprite = makeSpriteSheet({ cols: 10, rows: 10, thumbWidth: 160, thumbHeight: 90 });
    const blocks: SrtBlock[] = [{ timecode: '00:00:01,000 --> 00:00:05,000', text: 'Test' }];
    const html = renderBriefHtml(
      makeBriefData(),
      [],
      null,
      '/out/test.mp3',
      blocks,
      '/out',
      sprite,
    );
    expect(html).toContain('background-size:1600px 900px');
  });

  test('does not render rich player without mp3', () => {
    const blocks: SrtBlock[] = [{ timecode: '00:00:01,000 --> 00:00:05,000', text: 'Hello' }];
    const html = renderBriefHtml(
      makeBriefData(),
      [],
      null,
      null,
      blocks,
      '/out',
      makeSpriteSheet(),
    );
    expect(html).not.toContain('id="seekbar"');
    expect(html).not.toContain('id="play-btn"');
  });

  test('renders rich player with sprite sheet even without srt blocks', () => {
    const html = renderBriefHtml(
      makeBriefData(),
      [],
      null,
      '/out/test.mp3',
      [],
      '/out',
      makeSpriteSheet(),
    );
    expect(html).toContain('id="seekbar"');
    expect(html).toContain('id="play-btn"');
    expect(html).toContain('id="active-frame"');
    expect(html).not.toContain('class="hidden"');
  });
});

describe('BRIEF_PROMPTS config', () => {
  const styles: BriefStyle[] = ['short', 'keypoints', 'structured', 'meeting', 'lecture'];

  test('has prompts for all styles', () => {
    for (const style of styles) {
      expect(BRIEF_PROMPTS[style]).toBeDefined();
      expect(BRIEF_PROMPTS[style].system).toBeTruthy();
      expect(BRIEF_PROMPTS[style].user).toBeTruthy();
    }
  });

  test('all user prompts contain {{transcript}} placeholder', () => {
    for (const style of styles) {
      expect(BRIEF_PROMPTS[style].user).toContain('{{transcript}}');
    }
  });

  test('all system prompts contain {{lang}} placeholder', () => {
    for (const style of styles) {
      expect(BRIEF_PROMPTS[style].system).toContain('{{lang}}');
    }
  });

  test('all user prompts contain {{lang}} placeholder', () => {
    for (const style of styles) {
      expect(BRIEF_PROMPTS[style].user).toContain('{{lang}}');
    }
  });

  test('all system prompts instruct JSON format', () => {
    for (const style of styles) {
      expect(BRIEF_PROMPTS[style].system).toContain('JSON');
    }
  });

  test('all user prompts mention JSON', () => {
    for (const style of styles) {
      expect(BRIEF_PROMPTS[style].user).toContain('JSON');
    }
  });

  test('all user prompts mention tags', () => {
    for (const style of styles) {
      expect(BRIEF_PROMPTS[style].user).toContain('"tags"');
    }
  });

  test('CHUNK_SUMMARY_PROMPT contains required placeholders', () => {
    expect(CHUNK_SUMMARY_PROMPT).toContain('{{lang}}');
    expect(CHUNK_SUMMARY_PROMPT).toContain('{{chunk_num}}');
    expect(CHUNK_SUMMARY_PROMPT).toContain('{{total_chunks}}');
    expect(CHUNK_SUMMARY_PROMPT).toContain('{{transcript}}');
  });
});

describe('rerenderBrief', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'brfly-test-'));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  const sampleBriefData: BriefData = {
    title: 'Test Title',
    summary: 'Test summary content.',
    keyPoints: ['Point A', 'Point B'],
    meta: {
      style: 'structured',
      lang: 'en',
      ollamaModel: 'llama3:8b',
      whisperModel: 'large-v3',
      generatedAt: '2025-01-01T00:00:00.000Z',
    },
  };

  test('generates MD and HTML from existing brief.json', async () => {
    const jsonFile = join(tmpDir, 'test.large-v3.llama3-8b.brief.json');
    await writeFile(jsonFile, JSON.stringify(sampleBriefData), 'utf-8');

    const result = await rerenderBrief(jsonFile, tmpDir, []);
    expect(result).not.toBeNull();
    expect(result!.mdFile).toEndWith('.brief.md');
    expect(result!.htmlFile).toEndWith('.brief.html');

    const md = await readFile(result!.mdFile, 'utf-8');
    expect(md).toContain('# Test Title');
    expect(md).toContain('Test summary content.');
    expect(md).toContain('Point A');

    const html = await readFile(result!.htmlFile, 'utf-8');
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('Test Title');
  });

  test('returns correct style and ollamaModel from metadata', async () => {
    const jsonFile = join(tmpDir, 'test.large-v3.llama3-8b.brief.json');
    await writeFile(jsonFile, JSON.stringify(sampleBriefData), 'utf-8');

    const result = await rerenderBrief(jsonFile, tmpDir, []);
    expect(result).not.toBeNull();
    expect(result!.style).toBe('structured');
    expect(result!.ollamaModel).toBe('llama3:8b');
  });

  test('includes frame files in rendered output', async () => {
    const jsonFile = join(tmpDir, 'test.large-v3.llama3-8b.brief.json');
    await writeFile(jsonFile, JSON.stringify(sampleBriefData), 'utf-8');

    const frameFiles = [join(tmpDir, 'test_00m00s.png'), join(tmpDir, 'test_01m30s.png')];
    const result = await rerenderBrief(jsonFile, tmpDir, frameFiles);
    expect(result).not.toBeNull();

    const md = await readFile(result!.mdFile, 'utf-8');
    expect(md).toContain('## Frames');
    expect(md).toContain('test_00m00s.png');
  });

  test('loads SRT blocks when SRT file exists', async () => {
    const jsonFile = join(tmpDir, 'test.large-v3.llama3-8b.brief.json');
    await writeFile(jsonFile, JSON.stringify(sampleBriefData), 'utf-8');

    const srtContent = `1\n00:00:01,000 --> 00:00:05,000\nHello world\n\n2\n00:01:00,000 --> 00:01:10,000\nSecond line\n`;
    await writeFile(join(tmpDir, 'test.large-v3.srt'), srtContent, 'utf-8');

    const result = await rerenderBrief(jsonFile, tmpDir, []);
    expect(result).not.toBeNull();

    const md = await readFile(result!.mdFile, 'utf-8');
    expect(md).toContain('## Subtitles');
    expect(md).toContain('Hello world');
    expect(md).toContain('Second line');
  });

  test('returns skipped for mismatched filename/metadata', async () => {
    const jsonFile = join(tmpDir, 'wrong-name.brief.json');
    await writeFile(jsonFile, JSON.stringify(sampleBriefData), 'utf-8');

    const result = await rerenderBrief(jsonFile, tmpDir, []);
    expect('skipped' in result).toBe(true);
    expect((result as any).skipped).toContain('wrong-name.brief.json');
  });

  test('returns skipped for invalid JSON', async () => {
    const jsonFile = join(tmpDir, 'test.large-v3.llama3-8b.brief.json');
    await writeFile(jsonFile, 'not valid json', 'utf-8');

    const result = await rerenderBrief(jsonFile, tmpDir, []);
    expect('skipped' in result).toBe(true);
    expect((result as any).skipped).toContain('Re-render failed');
  });

  test('includes mp3 reference in rendered HTML when mp3 exists', async () => {
    const jsonFile = join(tmpDir, 'test.large-v3.llama3-8b.brief.json');
    await writeFile(jsonFile, JSON.stringify(sampleBriefData), 'utf-8');
    await writeFile(join(tmpDir, 'test.mp3'), 'fake-mp3-data', 'utf-8');

    const srtContent = `1\n00:00:01,000 --> 00:00:05,000\nHello\n`;
    await writeFile(join(tmpDir, 'test.large-v3.srt'), srtContent, 'utf-8');

    const result = await rerenderBrief(jsonFile, tmpDir, []);
    expect(result).not.toBeNull();

    const html = await readFile(result!.htmlFile, 'utf-8');
    expect(html).toContain('test.mp3');
  });
});

describe('escapeJsString', () => {
  test('round-trips through a JS string literal', () => {
    const text = "it's a \\ path\nnext line </script><b>x</b>   end";
    expect(new Function(`return '${escapeJsString(text)}';`)()).toBe(text.replace(/\r/g, ''));
  });

  test('never emits a closing script tag', () => {
    expect(escapeJsString('</script><script>alert(1)</script>')).not.toContain('</');
  });
});

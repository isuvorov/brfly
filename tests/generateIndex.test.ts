import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BriefEntry } from '../src/brief/generateIndex.js';
import {
  collectBriefs,
  collectUniqueTags,
  findThumbnail,
  formatGroupDate,
  formatGroupDateTime,
  generateIndex,
  getModelReliabilityIndex,
  parseNameAsDate,
  pickBestBrief,
  renderIndexHtml,
  renderIndexMarkdown,
  sortByModelReliability,
  transliterate,
} from '../src/brief/generateIndex.js';
import type { BriefData } from '../src/types.js';

function makeBriefData(overrides?: Partial<BriefData>): BriefData {
  return {
    title: 'Test Title',
    summary: 'Test summary.',
    ...overrides,
    meta: {
      style: 'structured',
      lang: 'en',
      ollamaModel: 'llama3:8b',
      whisperModel: 'large-v3',
      generatedAt: '2025-01-01T00:00:00.000Z',
      ...overrides?.meta,
    },
  };
}

function makeBriefEntry(overrides?: Partial<BriefEntry>): BriefEntry {
  return {
    name: 'test',
    whisperModel: 'large-v3',
    ollamaSlug: 'llama3-8b',
    ollamaModel: 'llama3:8b',
    title: 'Test Title',
    briefData: makeBriefData(),
    mdFile: 'test.large-v3.llama3-8b.brief.md',
    htmlFile: 'test.large-v3.llama3-8b.brief.html',
    thumbnail: null,
    ...overrides,
  };
}

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'brfly-index-test-'));
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe('collectBriefs', () => {
  test('returns empty array when no brief files', async () => {
    const briefs = await collectBriefs(tmpDir);
    expect(briefs).toEqual([]);
  });

  test('collects single brief', async () => {
    const data = makeBriefData({ title: 'Meeting Brief' });
    await writeFile(join(tmpDir, 'meeting.large-v3.llama3-8b.brief.json'), JSON.stringify(data));

    const briefs = await collectBriefs(tmpDir);
    expect(briefs).toHaveLength(1);
    expect(briefs[0].name).toBe('meeting');
    expect(briefs[0].whisperModel).toBe('large-v3');
    expect(briefs[0].ollamaSlug).toBe('llama3-8b');
    expect(briefs[0].ollamaModel).toBe('llama3:8b');
    expect(briefs[0].title).toBe('Meeting Brief');
    expect(briefs[0].mdFile).toBe('meeting.large-v3.llama3-8b.brief.md');
    expect(briefs[0].htmlFile).toBe('meeting.large-v3.llama3-8b.brief.html');
    expect(briefs[0].thumbnail).toBeNull();
  });

  test('collects multiple briefs from different models', async () => {
    const data1 = makeBriefData({
      title: 'Brief A',
      meta: {
        style: 'structured',
        lang: 'en',
        ollamaModel: 'llama3:8b',
        whisperModel: 'large-v3',
        generatedAt: '',
      },
    });
    const data2 = makeBriefData({
      title: 'Brief B',
      meta: {
        style: 'structured',
        lang: 'en',
        ollamaModel: 'gemma3:12b',
        whisperModel: 'large-v3',
        generatedAt: '',
      },
    });

    await writeFile(join(tmpDir, 'file1.large-v3.llama3-8b.brief.json'), JSON.stringify(data1));
    await writeFile(join(tmpDir, 'file1.large-v3.gemma3-12b.brief.json'), JSON.stringify(data2));

    const briefs = await collectBriefs(tmpDir);
    expect(briefs).toHaveLength(2);
  });

  test('skips non-brief JSON files', async () => {
    await writeFile(join(tmpDir, 'config.json'), '{}');
    await writeFile(join(tmpDir, 'other.txt'), 'hello');

    const briefs = await collectBriefs(tmpDir);
    expect(briefs).toEqual([]);
  });

  test('skips malformed brief JSON files', async () => {
    await writeFile(join(tmpDir, 'bad.large-v3.llama3-8b.brief.json'), 'not json');

    const briefs = await collectBriefs(tmpDir);
    expect(briefs).toEqual([]);
  });

  test('correctly parses model with dot in name (qwen2.5:14b)', async () => {
    const data = makeBriefData({
      title: 'Dot Model Brief',
      meta: {
        style: 'structured',
        lang: 'en',
        ollamaModel: 'qwen2.5:14b',
        whisperModel: 'large-v3',
        generatedAt: '',
      },
    });
    await writeFile(join(tmpDir, 'meeting.large-v3.qwen2.5-14b.brief.json'), JSON.stringify(data));

    const briefs = await collectBriefs(tmpDir);
    expect(briefs).toHaveLength(1);
    expect(briefs[0].name).toBe('meeting');
    expect(briefs[0].whisperModel).toBe('large-v3');
    expect(briefs[0].ollamaSlug).toBe('qwen2.5-14b');
    expect(briefs[0].ollamaModel).toBe('qwen2.5:14b');
  });

  test('finds thumbnail from frame files in directory', async () => {
    const data = makeBriefData({ title: 'With Frames' });
    await writeFile(join(tmpDir, 'meeting.large-v3.llama3-8b.brief.json'), JSON.stringify(data));
    // Create fake frame files
    await writeFile(join(tmpDir, 'meeting_0m10s.png'), '');
    await writeFile(join(tmpDir, 'meeting_1m30s.png'), '');
    await writeFile(join(tmpDir, 'meeting_3m00s.png'), '');

    const briefs = await collectBriefs(tmpDir);
    expect(briefs).toHaveLength(1);
    expect(briefs[0].thumbnail).toBe('meeting_1m30s.png');
  });

  test('ignores sprite files when finding thumbnail', async () => {
    const data = makeBriefData({ title: 'Sprites Only' });
    await writeFile(join(tmpDir, 'meeting.large-v3.llama3-8b.brief.json'), JSON.stringify(data));
    await writeFile(join(tmpDir, 'meeting_sprites.png'), '');

    const briefs = await collectBriefs(tmpDir);
    expect(briefs).toHaveLength(1);
    expect(briefs[0].thumbnail).toBeNull();
  });
});

describe('findThumbnail', () => {
  test('returns middle frame from sorted list', () => {
    const entries = [
      'meeting_0m10s.png',
      'meeting_1m00s.png',
      'meeting_2m30s.png',
      'meeting_4m00s.png',
      'meeting_5m00s.png',
    ];
    expect(findThumbnail(entries, 'meeting')).toBe('meeting_2m30s.png');
  });

  test('returns null when no matching frames', () => {
    const entries = ['other_0m10s.png', 'meeting_sprites.png'];
    expect(findThumbnail(entries, 'meeting')).toBeNull();
  });

  test('returns single frame when only one exists', () => {
    const entries = ['meeting_0m10s.png'];
    expect(findThumbnail(entries, 'meeting')).toBe('meeting_0m10s.png');
  });

  test('does not match files with name prefix only', () => {
    const entries = ['meetingextra_0m10s.png'];
    expect(findThumbnail(entries, 'meeting')).toBeNull();
  });
});

describe('transliterate', () => {
  test('converts Latin to Cyrillic (MCP -> МСР)', () => {
    const result = transliterate('MCP');
    expect(result.cyrillic).toBe('\u043c\u0441\u043f');
  });

  test('converts Cyrillic to Latin', () => {
    const result = transliterate('\u041c\u0421\u041f');
    // С maps to c (since both c and s map to С, reverse takes first)
    expect(result.latin).toBe('mcp');
  });

  test('passes through unmapped characters', () => {
    const result = transliterate('hello 123');
    expect(result.latin).toBe('hello 123');
    expect(result.cyrillic).toContain('123');
  });

  test('handles empty string', () => {
    const result = transliterate('');
    expect(result.latin).toBe('');
    expect(result.cyrillic).toBe('');
  });

  test('handles mixed Latin and Cyrillic', () => {
    const result = transliterate('A\u0411');
    expect(result.latin).toContain('a');
    expect(result.latin).toContain('b');
  });
});

describe('formatGroupDate', () => {
  test('formats ISO date as "d Mon YYYY"', () => {
    expect(formatGroupDate('2025-01-01T00:00:00.000Z')).toBe('1 Jan 2025');
  });

  test('formats February date', () => {
    expect(formatGroupDate('2025-02-12T10:30:00.000Z')).toBe('12 Feb 2025');
  });

  test('returns empty string for invalid date', () => {
    expect(formatGroupDate('')).toBe('');
    expect(formatGroupDate('not-a-date')).toBe('');
  });
});

describe('parseNameAsDate', () => {
  test('parses valid datetime filename', () => {
    const d = parseNameAsDate('2026-01-27 11-43-21');
    expect(d).not.toBeNull();
    expect(d!.getFullYear()).toBe(2026);
    expect(d!.getMonth()).toBe(0); // January
    expect(d!.getDate()).toBe(27);
    expect(d!.getHours()).toBe(11);
    expect(d!.getMinutes()).toBe(43);
    expect(d!.getSeconds()).toBe(21);
  });

  test('returns null for non-datetime filename', () => {
    expect(parseNameAsDate('meeting-notes')).toBeNull();
    expect(parseNameAsDate('2025-01-15')).toBeNull();
    expect(parseNameAsDate('')).toBeNull();
  });

  test('returns null for partial match', () => {
    expect(parseNameAsDate('2025-01-15 10-30')).toBeNull();
  });
});

describe('formatGroupDateTime', () => {
  test('formats date with start time only', () => {
    const d = new Date(2025, 0, 27, 11, 43, 0);
    expect(formatGroupDateTime(d)).toBe('27 Jan 2025, 11:43');
  });

  test('formats date with time range when duration provided', () => {
    const d = new Date(2025, 0, 27, 11, 43, 0);
    const result = formatGroupDateTime(d, 1800); // 30 minutes
    expect(result).toBe('27 Jan 2025, 11:43 \u2013 12:13');
  });

  test('formats time range crossing hour boundary', () => {
    const d = new Date(2025, 0, 27, 11, 43, 21);
    const result = formatGroupDateTime(d, 3600); // 1 hour
    expect(result).toBe('27 Jan 2025, 11:43 \u2013 12:43');
  });

  test('returns start time only when duration is 0', () => {
    const d = new Date(2025, 0, 27, 11, 43, 0);
    expect(formatGroupDateTime(d, 0)).toBe('27 Jan 2025, 11:43');
  });
});

describe('collectUniqueTags', () => {
  test('collects unique tags from briefs', () => {
    const briefs = [
      makeBriefEntry({ briefData: makeBriefData({ tags: ['planning', 'design'] }) }),
      makeBriefEntry({ briefData: makeBriefData({ tags: ['planning', 'review'] }) }),
    ];
    const tags = collectUniqueTags(briefs);
    expect(tags).toEqual(['design', 'planning', 'review']);
  });

  test('returns empty array when no tags', () => {
    const briefs = [makeBriefEntry({ briefData: makeBriefData() })];
    expect(collectUniqueTags(briefs)).toEqual([]);
  });
});

describe('model reliability sorting', () => {
  const order = ['gemma3:12b', 'qwen2.5:14b', 'llama3:8b'];

  test('getModelReliabilityIndex returns correct index', () => {
    expect(getModelReliabilityIndex('gemma3:12b', order)).toBe(0);
    expect(getModelReliabilityIndex('llama3:8b', order)).toBe(2);
  });

  test('getModelReliabilityIndex returns order.length for unknown model', () => {
    expect(getModelReliabilityIndex('unknown:7b', order)).toBe(3);
  });

  test('sortByModelReliability sorts entries by model order', () => {
    const entries = [
      makeBriefEntry({ ollamaModel: 'llama3:8b', title: 'Llama' }),
      makeBriefEntry({ ollamaModel: 'gemma3:12b', title: 'Gemma' }),
    ];
    const sorted = sortByModelReliability(entries, order);
    expect(sorted[0].ollamaModel).toBe('gemma3:12b');
    expect(sorted[1].ollamaModel).toBe('llama3:8b');
  });

  test('pickBestBrief returns the most reliable model entry', () => {
    const entries = [
      makeBriefEntry({ ollamaModel: 'llama3:8b', title: 'Llama' }),
      makeBriefEntry({ ollamaModel: 'gemma3:12b', title: 'Gemma' }),
    ];
    const best = pickBestBrief(entries, order);
    expect(best.ollamaModel).toBe('gemma3:12b');
  });
});

describe('renderIndexMarkdown', () => {
  test('uses best model title + date as heading', () => {
    const briefs = [makeBriefEntry({ name: 'meeting', title: 'Meeting Notes' })];

    const md = renderIndexMarkdown(briefs);
    expect(md).toContain('# Briefs');
    expect(md).toContain('## Meeting Notes');
    expect(md).toContain('1 Jan 2025');
    expect(md).toContain('[Meeting Notes](test.large-v3.llama3-8b.brief.md)');
    expect(md).toContain('llama3:8b');
  });

  test('includes style in meta', () => {
    const briefs = [makeBriefEntry({ name: 'meeting', title: 'Meeting Notes' })];

    const md = renderIndexMarkdown(briefs);
    expect(md).toContain('structured');
  });

  test('includes duration and word count when available', () => {
    const data = makeBriefData({
      meta: {
        style: 'structured',
        lang: 'en',
        ollamaModel: 'llama3:8b',
        whisperModel: 'large-v3',
        generatedAt: '2025-01-01T00:00:00.000Z',
        durationSeconds: 330,
        wordCount: 1500,
      },
    });
    const briefs = [
      makeBriefEntry({
        name: 'meeting',
        title: 'Meeting',
        briefData: data,
        mdFile: 'meeting.brief.md',
      }),
    ];

    const md = renderIndexMarkdown(briefs);
    expect(md).toContain('5m 30s');
    expect(md).toContain('1500 words');
  });

  test('groups multiple models under same file with best title heading', () => {
    const briefs = [
      makeBriefEntry({
        name: 'file1',
        ollamaSlug: 'llama3-8b',
        ollamaModel: 'llama3:8b',
        title: 'Title A',
        mdFile: 'file1.large-v3.llama3-8b.brief.md',
      }),
      makeBriefEntry({
        name: 'file1',
        ollamaSlug: 'gemma3-12b',
        ollamaModel: 'gemma3:12b',
        title: 'Title B',
        briefData: makeBriefData({
          title: 'Title B',
          meta: {
            style: 'structured',
            lang: 'en',
            ollamaModel: 'gemma3:12b',
            whisperModel: 'large-v3',
            generatedAt: '2025-01-01T00:00:00.000Z',
          },
        }),
        mdFile: 'file1.large-v3.gemma3-12b.brief.md',
      }),
    ];

    const md = renderIndexMarkdown(briefs);
    // gemma3 is first in DEFAULT_OLLAMA_MODELS, so "Title B" should be the heading
    expect(md).toContain('## Title B');
    expect(md).toContain('llama3:8b');
    expect(md).toContain('gemma3:12b');
    // Only one h2 for the group
    expect(md.match(/## Title B/g)).toHaveLength(1);
  });

  test('renders separate h2 sections for different files', () => {
    const briefs = [
      makeBriefEntry({ name: 'meeting', title: 'Meeting' }),
      makeBriefEntry({ name: 'interview', title: 'Interview' }),
    ];

    const md = renderIndexMarkdown(briefs);
    expect(md).toContain('## Meeting');
    expect(md).toContain('## Interview');
  });

  test('links point to .md files only', () => {
    const briefs = [
      makeBriefEntry({
        name: 'test',
        title: 'Test',
        mdFile: 'test.large-v3.llama3-8b.brief.md',
        htmlFile: 'test.large-v3.llama3-8b.brief.html',
      }),
    ];

    const md = renderIndexMarkdown(briefs);
    expect(md).toContain('.brief.md)');
    expect(md).not.toContain('.brief.html)');
  });

  test('omits date when generatedAt is empty', () => {
    const data = makeBriefData({
      meta: {
        style: 'structured',
        lang: 'en',
        ollamaModel: 'llama3:8b',
        whisperModel: 'large-v3',
        generatedAt: '',
      },
    });
    const briefs = [makeBriefEntry({ name: 'test', title: 'No Date', briefData: data })];

    const md = renderIndexMarkdown(briefs);
    expect(md).toContain('## No Date\n');
    // Heading should not have "— date" part (the em dash in list items is ok)
    expect(md).not.toMatch(/^## No Date —/m);
  });

  test('shows time range when filename is datetime', () => {
    const data = makeBriefData({
      meta: {
        style: 'structured',
        lang: 'en',
        ollamaModel: 'llama3:8b',
        whisperModel: 'large-v3',
        generatedAt: '2025-01-27T14:00:00.000Z',
        durationSeconds: 1800,
      },
    });
    const briefs = [
      makeBriefEntry({ name: '2025-01-27 11-43-21', title: 'Meeting', briefData: data }),
    ];

    const md = renderIndexMarkdown(briefs);
    expect(md).toContain('27 Jan 2025, 11:43');
    expect(md).toContain('\u2013');
  });

  test('appends tags to list items', () => {
    const data = makeBriefData({ tags: ['planning', 'design'] });
    const briefs = [makeBriefEntry({ name: 'test', title: 'Test', briefData: data })];

    const md = renderIndexMarkdown(briefs);
    expect(md).toContain('#planning');
    expect(md).toContain('#design');
  });
});

describe('renderIndexHtml', () => {
  test('renders valid HTML document', () => {
    const briefs = [
      makeBriefEntry({
        name: 'meeting',
        title: 'Meeting Notes',
        htmlFile: 'meeting.large-v3.llama3-8b.brief.html',
      }),
    ];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('</html>');
    expect(html).toContain('<title>Briefs</title>');
  });

  test('renders cards with title + date group heading', () => {
    const briefs = [
      makeBriefEntry({
        name: 'test',
        title: 'Test Title',
        htmlFile: 'test.large-v3.llama3-8b.brief.html',
      }),
    ];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('<h2>Test Title');
    expect(html).toContain('group-date');
    expect(html).toContain('1 Jan 2025');
    expect(html).toContain('data-group="test"');
    expect(html).toContain('data-title="Test Title"');
    expect(html).toContain('href="test.large-v3.llama3-8b.brief.html"');
    expect(html).toContain('llama3:8b');
  });

  test('renders card with summary preview', () => {
    const data = makeBriefData({
      summary: 'This is a test summary that describes the brief content.',
    });
    const briefs = [
      makeBriefEntry({ name: 'test', title: 'Test', briefData: data, htmlFile: 'test.brief.html' }),
    ];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('card-summary');
    expect(html).toContain('This is a test summary');
  });

  test('renders card with style and model pills', () => {
    const briefs = [makeBriefEntry({ name: 'test', title: 'Test', htmlFile: 'test.brief.html' })];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('pill-style');
    expect(html).toContain('structured');
    expect(html).toContain('pill-model');
    expect(html).toContain('llama3:8b');
  });

  test('renders card with duration and word count', () => {
    const data = makeBriefData({
      meta: {
        style: 'structured',
        lang: 'en',
        ollamaModel: 'llama3:8b',
        whisperModel: 'large-v3',
        generatedAt: '2025-01-01T00:00:00.000Z',
        durationSeconds: 330,
        wordCount: 1500,
      },
    });
    const briefs = [
      makeBriefEntry({ name: 'test', title: 'Test', briefData: data, htmlFile: 'test.brief.html' }),
    ];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('5m 30s');
    expect(html).toContain('1,500 words');
  });

  test('renders card with key points and action items count', () => {
    const data = makeBriefData({
      keyPoints: ['point 1', 'point 2', 'point 3'],
      actionItems: ['action 1', 'action 2'],
    });
    const briefs = [
      makeBriefEntry({ name: 'test', title: 'Test', briefData: data, htmlFile: 'test.brief.html' }),
    ];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('3 key points');
    expect(html).toContain('2 actions');
  });

  test('renders stats bar', () => {
    const data = makeBriefData({
      meta: {
        style: 'structured',
        lang: 'en',
        ollamaModel: 'llama3:8b',
        whisperModel: 'large-v3',
        generatedAt: '2025-01-01T00:00:00.000Z',
        durationSeconds: 300,
        wordCount: 500,
      },
    });
    const briefs = [
      makeBriefEntry({ name: 'file1', title: 'A', briefData: data, htmlFile: 'a.html' }),
      makeBriefEntry({ name: 'file2', title: 'B', briefData: data, htmlFile: 'b.html' }),
    ];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('stats-bar');
    expect(html).toContain('2'); // 2 briefs
    expect(html).toContain('1,000'); // 500+500 words
  });

  test('renders search input', () => {
    const briefs = [makeBriefEntry({ name: 'test', title: 'Test', htmlFile: 'test.brief.html' })];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('search-input');
    expect(html).toContain('placeholder="Search briefs..."');
  });

  test('renders filter pills when multiple styles exist', () => {
    const data1 = makeBriefData({
      meta: {
        style: 'structured',
        lang: 'en',
        ollamaModel: 'llama3:8b',
        whisperModel: 'large-v3',
        generatedAt: '',
      },
    });
    const data2 = makeBriefData({
      meta: {
        style: 'meeting',
        lang: 'en',
        ollamaModel: 'llama3:8b',
        whisperModel: 'large-v3',
        generatedAt: '',
      },
    });
    const briefs = [
      makeBriefEntry({ name: 'f1', title: 'A', briefData: data1, htmlFile: 'a.html' }),
      makeBriefEntry({ name: 'f2', title: 'B', briefData: data2, htmlFile: 'b.html' }),
    ];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('data-filter-style="structured"');
    expect(html).toContain('data-filter-style="meeting"');
  });

  test('renders filter pills when multiple models exist', () => {
    const briefs = [
      makeBriefEntry({ name: 'f1', title: 'A', htmlFile: 'a.html' }),
      makeBriefEntry({
        name: 'f1',
        ollamaSlug: 'gemma3-12b',
        ollamaModel: 'gemma3:12b',
        title: 'B',
        briefData: makeBriefData({
          meta: {
            style: 'structured',
            lang: 'en',
            ollamaModel: 'gemma3:12b',
            whisperModel: 'large-v3',
            generatedAt: '',
          },
        }),
        htmlFile: 'b.html',
      }),
    ];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('data-filter-model="llama3:8b"');
    expect(html).toContain('data-filter-model="gemma3:12b"');
  });

  test('does not render style filter buttons when only one style', () => {
    const briefs = [makeBriefEntry({ name: 'test', title: 'Test', htmlFile: 'test.html' })];

    const html = renderIndexHtml(briefs);
    expect(html).not.toContain('id="style-filters"');
  });

  test('renders view toggle buttons', () => {
    const briefs = [makeBriefEntry({ name: 'test', title: 'Test', htmlFile: 'test.html' })];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('id="view-grid"');
    expect(html).toContain('id="view-table"');
  });

  test('renders table view with sortable columns', () => {
    const briefs = [makeBriefEntry({ name: 'test', title: 'Test', htmlFile: 'test.brief.html' })];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('table-view');
    expect(html).toContain('data-sort="file"');
    expect(html).toContain('data-sort="title"');
    expect(html).toContain('data-sort="duration"');
  });

  test('groups multiple models under same file group with best title', () => {
    const briefs = [
      makeBriefEntry({
        name: 'file1',
        ollamaSlug: 'llama3-8b',
        ollamaModel: 'llama3:8b',
        title: 'Title A',
        htmlFile: 'file1.large-v3.llama3-8b.brief.html',
      }),
      makeBriefEntry({
        name: 'file1',
        ollamaSlug: 'gemma3-12b',
        ollamaModel: 'gemma3:12b',
        title: 'Title B',
        briefData: makeBriefData({
          title: 'Title B',
          meta: {
            style: 'structured',
            lang: 'en',
            ollamaModel: 'gemma3:12b',
            whisperModel: 'large-v3',
            generatedAt: '2025-01-01T00:00:00.000Z',
          },
        }),
        htmlFile: 'file1.large-v3.gemma3-12b.brief.html',
      }),
    ];

    const html = renderIndexHtml(briefs);
    // gemma3 is first in DEFAULT_OLLAMA_MODELS so "Title B" is the best heading
    expect(html).toContain('<h2>Title B');
    expect(html).toContain('llama3:8b');
    expect(html).toContain('gemma3:12b');
  });

  test('links point to .html files', () => {
    const briefs = [
      makeBriefEntry({
        name: 'test',
        title: 'Test',
        mdFile: 'test.large-v3.llama3-8b.brief.md',
        htmlFile: 'test.large-v3.llama3-8b.brief.html',
      }),
    ];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('.brief.html"');
  });

  test('escapes HTML entities in titles', () => {
    const briefs = [
      makeBriefEntry({
        name: 'test',
        title: '<script>alert("xss")</script>',
        htmlFile: 'test.brief.html',
      }),
    ];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('&lt;script&gt;');
  });

  test('includes theme toggle', () => {
    const briefs = [makeBriefEntry({ name: 'test', title: 'Test', htmlFile: 'test.brief.html' })];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('class="theme-toggle"');
    expect(html).toContain('toggleTheme()');
  });

  test('uses CSS custom properties', () => {
    const briefs = [makeBriefEntry({ name: 'test', title: 'Test', htmlFile: 'test.brief.html' })];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('--bg');
    expect(html).toContain('--text');
    expect(html).toContain(':root.dark');
  });

  test('renders file group count badge', () => {
    const briefs = [
      makeBriefEntry({ name: 'file1', title: 'A', htmlFile: 'a.html' }),
      makeBriefEntry({
        name: 'file1',
        ollamaSlug: 'gemma3-12b',
        ollamaModel: 'gemma3:12b',
        title: 'B',
        briefData: makeBriefData({
          meta: {
            style: 'structured',
            lang: 'en',
            ollamaModel: 'gemma3:12b',
            whisperModel: 'large-v3',
            generatedAt: '',
          },
        }),
        htmlFile: 'b.html',
      }),
    ];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('file-group-count');
    expect(html).toContain('>2</span>');
  });

  test('renders card-grid container', () => {
    const briefs = [makeBriefEntry({ name: 'test', title: 'Test', htmlFile: 'test.html' })];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('card-grid');
    expect(html).toContain('class="card"');
  });

  test('includes keyboard shortcut script', () => {
    const briefs = [makeBriefEntry({ name: 'test', title: 'Test', htmlFile: 'test.html' })];

    const html = renderIndexHtml(briefs);
    expect(html).toContain("e.key==='/'");
  });

  test('includes fuzzy search functions in script', () => {
    const briefs = [makeBriefEntry({ name: 'test', title: 'Test', htmlFile: 'test.html' })];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('fuzzyMatch');
    expect(html).toContain('_latinToCyrillic');
    expect(html).toContain('_cyrillicToLatin');
  });

  test('renders card with thumbnail when present', () => {
    const briefs = [
      makeBriefEntry({
        name: 'test',
        title: 'Test',
        htmlFile: 'test.html',
        thumbnail: 'test_1m30s.png',
      }),
    ];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('card-thumb');
    expect(html).toContain('src="test_1m30s.png"');
    expect(html).toContain('loading="lazy"');
  });

  test('omits card thumbnail when null', () => {
    const briefs = [
      makeBriefEntry({ name: 'test', title: 'Test', htmlFile: 'test.html', thumbnail: null }),
    ];

    const html = renderIndexHtml(briefs);
    // CSS class definition exists but no actual element should be rendered
    expect(html).not.toContain('<div class="card-thumb">');
  });

  test('includes card-thumb CSS', () => {
    const briefs = [makeBriefEntry({ name: 'test', title: 'Test', htmlFile: 'test.html' })];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('.card-thumb');
    expect(html).toContain('aspect-ratio: 16/9');
    expect(html).toContain('object-fit: cover');
  });

  test('renders data-title and data-date attributes on file group', () => {
    const briefs = [makeBriefEntry({ name: 'test', title: 'Test Title', htmlFile: 'test.html' })];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('data-title="Test Title"');
    expect(html).toContain('data-date="1 Jan 2025"');
  });

  test('renders tag filter pills when briefs have tags', () => {
    const data = makeBriefData({ tags: ['planning', 'design'] });
    const briefs = [
      makeBriefEntry({ name: 'test', title: 'Test', briefData: data, htmlFile: 'test.html' }),
    ];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('id="tag-filters"');
    expect(html).toContain('data-filter-tag="design"');
    expect(html).toContain('data-filter-tag="planning"');
  });

  test('does not render tag filters when no tags', () => {
    const briefs = [makeBriefEntry({ name: 'test', title: 'Test', htmlFile: 'test.html' })];

    const html = renderIndexHtml(briefs);
    expect(html).not.toContain('id="tag-filters"');
  });

  test('renders tag pills on cards', () => {
    const data = makeBriefData({ tags: ['planning', 'design'] });
    const briefs = [
      makeBriefEntry({ name: 'test', title: 'Test', briefData: data, htmlFile: 'test.html' }),
    ];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('pill-tag');
    expect(html).toContain('>planning</span>');
    expect(html).toContain('>design</span>');
  });

  test('renders data-tags attribute on cards', () => {
    const data = makeBriefData({ tags: ['planning', 'design'] });
    const briefs = [
      makeBriefEntry({ name: 'test', title: 'Test', briefData: data, htmlFile: 'test.html' }),
    ];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('data-tags="planning,design"');
  });

  test('renders data-tags attribute on table rows', () => {
    const data = makeBriefData({ tags: ['review'] });
    const briefs = [
      makeBriefEntry({ name: 'test', title: 'Test', briefData: data, htmlFile: 'test.html' }),
    ];

    const html = renderIndexHtml(briefs);
    // Check that the table row has data-tags
    expect(html).toMatch(/tr[^>]*data-tags="review"/);
  });

  test('heading shows time range when filename is datetime', () => {
    const data = makeBriefData({
      meta: {
        style: 'structured',
        lang: 'en',
        ollamaModel: 'llama3:8b',
        whisperModel: 'large-v3',
        generatedAt: '2025-01-27T14:00:00.000Z',
        durationSeconds: 1800,
      },
    });
    const briefs = [
      makeBriefEntry({
        name: '2025-01-27 11-43-21',
        title: 'Meeting',
        briefData: data,
        htmlFile: 'meeting.html',
      }),
    ];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('27 Jan 2025, 11:43');
    expect(html).toContain('\u2013');
  });

  test('includes tag filter JS', () => {
    const data = makeBriefData({ tags: ['planning'] });
    const briefs = [
      makeBriefEntry({ name: 'test', title: 'Test', briefData: data, htmlFile: 'test.html' }),
    ];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('activeTag');
    expect(html).toContain('data-filter-tag');
  });

  test('pill-tag CSS is included', () => {
    const briefs = [makeBriefEntry({ name: 'test', title: 'Test', htmlFile: 'test.html' })];

    const html = renderIndexHtml(briefs);
    expect(html).toContain('.pill-tag');
    expect(html).toContain('#10b981');
  });
});

describe('generateIndex', () => {
  test('creates index.md and index.html', async () => {
    const data = makeBriefData({ title: 'My Brief' });
    await writeFile(join(tmpDir, 'file1.large-v3.llama3-8b.brief.json'), JSON.stringify(data));

    const result = await generateIndex(tmpDir);
    expect(result.count).toBe(1);
    expect(result.mdFile).toBe(join(tmpDir, 'index.md'));
    expect(result.htmlFile).toBe(join(tmpDir, 'index.html'));

    const md = await Bun.file(result.mdFile).text();
    expect(md).toContain('My Brief');
    expect(md).toContain('.brief.md');

    const html = await Bun.file(result.htmlFile).text();
    expect(html).toContain('My Brief');
    expect(html).toContain('.brief.html');
  });

  test('returns count 0 when no briefs', async () => {
    const result = await generateIndex(tmpDir);
    expect(result.count).toBe(0);
    expect(result.mdFile).toBe('');
    expect(result.htmlFile).toBe('');
  });
});

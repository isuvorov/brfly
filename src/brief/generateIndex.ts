import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_OLLAMA_MODELS, ollamaModelSlug, parseOllamaModels } from '../config.js';
import type { BriefData } from '../types.js';
import { log } from '../utils/log.js';
import {
  buildThemeCSS,
  buildThemeScript,
  buildThemeToggleButton,
  buildThemeToggleScript,
} from './renderBrief.js';

export interface BriefEntry {
  name: string;
  whisperModel: string;
  ollamaSlug: string;
  ollamaModel: string;
  title: string;
  briefData: BriefData;
  mdFile: string;
  htmlFile: string;
  thumbnail: string | null;
}

// --- Transliteration ---

const LATIN_TO_CYRILLIC: Record<string, string> = {
  a: '\u0430',
  b: '\u0431',
  c: '\u0441',
  d: '\u0434',
  e: '\u0435',
  f: '\u0444',
  g: '\u0433',
  h: '\u0445',
  i: '\u0438',
  j: '\u0439',
  k: '\u043a',
  l: '\u043b',
  m: '\u043c',
  n: '\u043d',
  o: '\u043e',
  p: '\u043f',
  r: '\u0440',
  s: '\u0441',
  t: '\u0442',
  u: '\u0443',
  v: '\u0432',
  w: '\u0432',
  x: '\u043a\u0441',
  y: '\u044b',
  z: '\u0437',
};

const CYRILLIC_TO_LATIN: Record<string, string> = {};
for (const [lat, cyr] of Object.entries(LATIN_TO_CYRILLIC)) {
  if (cyr.length === 1 && !CYRILLIC_TO_LATIN[cyr]) {
    CYRILLIC_TO_LATIN[cyr] = lat;
  }
}
// Additional Cyrillic chars that don't have a direct reverse
CYRILLIC_TO_LATIN['\u0436'] = 'zh';
CYRILLIC_TO_LATIN['\u0447'] = 'ch';
CYRILLIC_TO_LATIN['\u0448'] = 'sh';
CYRILLIC_TO_LATIN['\u0449'] = 'sch';
CYRILLIC_TO_LATIN['\u044e'] = 'yu';
CYRILLIC_TO_LATIN['\u044f'] = 'ya';
CYRILLIC_TO_LATIN['\u0446'] = 'ts';
CYRILLIC_TO_LATIN['\u044d'] = 'e';
CYRILLIC_TO_LATIN['\u0439'] = 'j';
CYRILLIC_TO_LATIN['\u044b'] = 'y';

export function transliterate(input: string): { latin: string; cyrillic: string } {
  let latin = '';
  let cyrillic = '';
  const lower = input.toLowerCase();
  for (const ch of lower) {
    if (LATIN_TO_CYRILLIC[ch]) {
      cyrillic += LATIN_TO_CYRILLIC[ch];
      latin += ch;
    } else if (CYRILLIC_TO_LATIN[ch]) {
      latin += CYRILLIC_TO_LATIN[ch];
      cyrillic += ch;
    } else {
      latin += ch;
      cyrillic += ch;
    }
  }
  return { latin, cyrillic };
}

// --- Model reliability ---

export function getModelReliabilityIndex(model: string, order: string[]): number {
  const idx = order.indexOf(model);
  return idx === -1 ? order.length : idx;
}

export function sortByModelReliability(entries: BriefEntry[], order: string[]): BriefEntry[] {
  return [...entries].sort(
    (a, b) =>
      getModelReliabilityIndex(a.ollamaModel, order) -
      getModelReliabilityIndex(b.ollamaModel, order),
  );
}

export function pickBestBrief(entries: BriefEntry[], order: string[]): BriefEntry {
  return sortByModelReliability(entries, order)[0];
}

// --- Group date formatting ---

const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

export function formatGroupDate(isoDate: string): string {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export function parseNameAsDate(name: string): Date | null {
  const m = name.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(
    parseInt(m[1], 10),
    parseInt(m[2], 10) - 1,
    parseInt(m[3], 10),
    parseInt(m[4], 10),
    parseInt(m[5], 10),
    parseInt(m[6], 10),
  );
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

export function formatGroupDateTime(startDate: Date, durationSeconds?: number): string {
  const day = startDate.getDate();
  const mon = MONTH_NAMES[startDate.getMonth()];
  const year = startDate.getFullYear();
  const startTime = `${startDate.getHours()}:${String(startDate.getMinutes()).padStart(2, '0')}`;

  if (durationSeconds && durationSeconds > 0) {
    const endDate = new Date(startDate.getTime() + durationSeconds * 1000);
    const endTime = `${endDate.getHours()}:${String(endDate.getMinutes()).padStart(2, '0')}`;
    return `${day} ${mon} ${year}, ${startTime} \u2013 ${endTime}`;
  }

  return `${day} ${mon} ${year}, ${startTime}`;
}

export function collectUniqueTags(briefs: BriefEntry[]): string[] {
  const set = new Set<string>();
  for (const b of briefs) {
    if (b.briefData.tags) {
      for (const tag of b.briefData.tags) set.add(tag);
    }
  }
  return Array.from(set).sort();
}

// --- Thumbnail finder ---

export function findThumbnail(dirEntries: string[], name: string): string | null {
  const pattern = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}_\\d+m\\d+s\\.png$`);
  const frames = dirEntries.filter((f) => pattern.test(f) && !f.includes('_sprites'));
  if (frames.length === 0) return null;
  frames.sort();
  return frames[Math.floor(frames.length / 2)];
}

// --- Core data collection ---

export async function collectBriefs(outputDir: string): Promise<BriefEntry[]> {
  const entries = await readdir(outputDir);
  const briefJsonFiles = entries.filter((f) => f.endsWith('.brief.json')).sort();

  const briefs: BriefEntry[] = [];

  for (const file of briefJsonFiles) {
    try {
      const raw = await readFile(join(outputDir, file), 'utf-8');
      const data: BriefData = JSON.parse(raw);

      // Derive name from filename using metadata (avoids dot-splitting issues
      // with models like qwen2.5:14b whose slug is qwen2.5-14b)
      const withoutExt = file.replace('.brief.json', '');
      const whisperModel = data.meta.whisperModel;
      const slug = ollamaModelSlug(data.meta.ollamaModel);
      const suffix = `.${whisperModel}.${slug}`;
      if (!withoutExt.endsWith(suffix)) continue;
      const name = withoutExt.slice(0, -suffix.length);

      briefs.push({
        name,
        whisperModel,
        ollamaSlug: slug,
        ollamaModel: data.meta.ollamaModel,
        title: data.title,
        briefData: data,
        mdFile: file.replace('.brief.json', '.brief.md'),
        htmlFile: file.replace('.brief.json', '.brief.html'),
        thumbnail: findThumbnail(entries, name),
      });
    } catch (err: any) {
      log.warn(`Failed to read brief: ${file}: ${err.message}`);
    }
  }

  // Sort by date, newest first
  briefs.sort((a, b) => {
    const dateA = parseNameAsDate(a.name);
    const dateB = parseNameAsDate(b.name);
    if (dateA && dateB) return dateB.getTime() - dateA.getTime();
    const genA = a.briefData.meta.generatedAt || '';
    const genB = b.briefData.meta.generatedAt || '';
    return genB.localeCompare(genA);
  });

  return briefs;
}

function groupByFile(briefs: BriefEntry[]): Map<string, BriefEntry[]> {
  const groups = new Map<string, BriefEntry[]>();
  for (const brief of briefs) {
    const key = brief.name;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(brief);
  }
  return groups;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderIndexMarkdown(briefs: BriefEntry[]): string {
  const lines: string[] = [];
  lines.push('# Briefs');
  lines.push('');

  const modelOrder = parseOllamaModels(DEFAULT_OLLAMA_MODELS);
  const groups = groupByFile(briefs);

  for (const [name, entries] of groups) {
    const sorted = sortByModelReliability(entries, modelOrder);
    const best = sorted[0];
    const nameDate = parseNameAsDate(name);
    const dateStr = nameDate
      ? formatGroupDateTime(nameDate, best.briefData.meta.durationSeconds)
      : formatGroupDate(best.briefData.meta.generatedAt);
    const heading = dateStr ? `${best.title} — ${dateStr}` : best.title;
    lines.push(`## ${heading}`);
    lines.push('');
    for (const brief of sorted) {
      const d = brief.briefData;
      const metaParts: string[] = [brief.ollamaModel, d.meta.style];
      if (d.meta.durationSeconds) metaParts.push(formatDuration(d.meta.durationSeconds));
      if (d.meta.wordCount) metaParts.push(`${d.meta.wordCount} words`);
      if (d.tags && d.tags.length > 0) metaParts.push(d.tags.map((t) => `#${t}`).join(' '));
      lines.push(`- [${brief.title}](${brief.mdFile}) — ${metaParts.join(' | ')}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max).replace(/\s+\S*$/, '')}...`;
}

function collectUniqueValues(briefs: BriefEntry[], key: 'style' | 'model'): string[] {
  const set = new Set<string>();
  for (const b of briefs) {
    set.add(key === 'style' ? b.briefData.meta.style : b.ollamaModel);
  }
  return Array.from(set).sort();
}

function buildStatsHtml(briefs: BriefEntry[]): string {
  const totalBriefs = briefs.length;
  const totalFiles = new Set(briefs.map((b) => b.name)).size;
  const totalDuration = briefs.reduce((sum, b) => sum + (b.briefData.meta.durationSeconds || 0), 0);
  const totalWords = briefs.reduce((sum, b) => sum + (b.briefData.meta.wordCount || 0), 0);

  const stats: string[] = [];
  stats.push(
    `<span class="stat-item"><span class="stat-value">${totalBriefs}</span> brief${totalBriefs !== 1 ? 's' : ''}</span>`,
  );
  stats.push(
    `<span class="stat-item"><span class="stat-value">${totalFiles}</span> file${totalFiles !== 1 ? 's' : ''}</span>`,
  );
  if (totalDuration > 0)
    stats.push(
      `<span class="stat-item"><span class="stat-value">${formatDuration(totalDuration)}</span> total</span>`,
    );
  if (totalWords > 0)
    stats.push(
      `<span class="stat-item"><span class="stat-value">${totalWords.toLocaleString('en-US')}</span> words</span>`,
    );
  return stats.join('');
}

function buildCardHtml(brief: BriefEntry): string {
  const d = brief.briefData;
  const parts: string[] = [];

  const tagsStr = d.tags ? d.tags.join(',') : '';
  parts.push(
    `<a href="${escapeHtml(brief.htmlFile)}" class="card" data-file="${escapeHtml(brief.name)}" data-model="${escapeHtml(brief.ollamaModel)}" data-style="${escapeHtml(d.meta.style)}" data-tags="${escapeHtml(tagsStr)}">`,
  );

  // Thumbnail
  if (brief.thumbnail) {
    parts.push(
      `<div class="card-thumb"><img src="${escapeHtml(brief.thumbnail)}" loading="lazy" alt=""></div>`,
    );
  }

  // Card header
  parts.push(`<div class="card-header">`);
  parts.push(`<h3 class="card-title">${escapeHtml(brief.title)}</h3>`);
  parts.push(`</div>`);

  // Summary preview
  if (d.summary) {
    parts.push(`<p class="card-summary">${escapeHtml(truncate(d.summary, 140))}</p>`);
  }

  // Pills row
  parts.push(`<div class="card-pills">`);
  parts.push(`<span class="pill pill-style">${escapeHtml(d.meta.style)}</span>`);
  parts.push(`<span class="pill pill-model">${escapeHtml(brief.ollamaModel)}</span>`);
  if (d.tags) {
    for (const tag of d.tags) {
      parts.push(`<span class="pill pill-tag">${escapeHtml(tag)}</span>`);
    }
  }
  parts.push(`</div>`);

  // Meta row
  const metaItems: string[] = [];
  if (d.meta.durationSeconds)
    metaItems.push(`<span class="meta-item">${formatDuration(d.meta.durationSeconds)}</span>`);
  if (d.meta.wordCount)
    metaItems.push(
      `<span class="meta-item">${d.meta.wordCount.toLocaleString('en-US')} words</span>`,
    );
  if (d.keyPoints && d.keyPoints.length > 0)
    metaItems.push(
      `<span class="meta-item">${d.keyPoints.length} key point${d.keyPoints.length !== 1 ? 's' : ''}</span>`,
    );
  if (d.actionItems && d.actionItems.length > 0)
    metaItems.push(
      `<span class="meta-item meta-actions">${d.actionItems.length} action${d.actionItems.length !== 1 ? 's' : ''}</span>`,
    );
  if (metaItems.length > 0) {
    parts.push(`<div class="card-meta">${metaItems.join('')}</div>`);
  }

  parts.push('</a>');
  return parts.join('\n');
}

// --- Fuzzy search JS builder ---

function buildFuzzySearchJS(): string {
  return `
var _l2c=${JSON.stringify(LATIN_TO_CYRILLIC)};
var _c2l=${JSON.stringify(CYRILLIC_TO_LATIN)};
function _toLower(s){return s.toLowerCase();}
function _latinToCyrillic(s){var r='';for(var i=0;i<s.length;i++){r+=_l2c[s[i]]||s[i];}return r;}
function _cyrillicToLatin(s){var r='';for(var i=0;i<s.length;i++){r+=_c2l[s[i]]||s[i];}return r;}
function fuzzyMatch(text,query){
  if(!query)return true;
  var t=_toLower(text),q=_toLower(query);
  if(t.indexOf(q)!==-1)return true;
  var qCyr=_latinToCyrillic(q);
  if(qCyr!==q&&t.indexOf(qCyr)!==-1)return true;
  var qLat=_cyrillicToLatin(q);
  if(qLat!==q&&t.indexOf(qLat)!==-1)return true;
  return false;
}`;
}

export function renderIndexHtml(briefs: BriefEntry[]): string {
  const parts: string[] = [];

  const styles = collectUniqueValues(briefs, 'style');
  const models = collectUniqueValues(briefs, 'model');
  const tags = collectUniqueTags(briefs);
  const modelOrder = parseOllamaModels(DEFAULT_OLLAMA_MODELS);

  parts.push(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Briefs</title>
${buildThemeScript()}
<style>
  ${buildThemeCSS()}
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; color: var(--text); background: var(--bg); min-height: 100vh; }

  /* Header */
  .page-header { max-width: 1200px; margin: 0 auto; padding: 2rem 1.5rem 0; }
  .header-top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 1rem; }
  .header-top h1 { font-size: 2rem; margin: 0; letter-spacing: -0.02em; }
  .theme-toggle { background: none; border: 1px solid var(--btn-border); border-radius: 8px; padding: 0.4rem 0.7rem; cursor: pointer; font-size: 1rem; color: var(--text); transition: background 0.15s; }
  .theme-toggle:hover { background: var(--hover-bg); }

  /* Stats bar */
  .stats-bar { display: flex; gap: 1.5rem; flex-wrap: wrap; padding: 0.75rem 0; margin-bottom: 0.5rem; border-bottom: 1px solid var(--border); }
  .stat-item { font-size: 0.85rem; color: var(--text-secondary); }
  .stat-value { font-weight: 600; color: var(--text); margin-right: 0.2rem; }

  /* Toolbar: search + filter pills */
  .toolbar { max-width: 1200px; margin: 0 auto; padding: 0.75rem 1.5rem; position: sticky; top: 0; z-index: 20; background: var(--bg); border-bottom: 1px solid var(--border); backdrop-filter: blur(8px); }
  .search-row { display: flex; gap: 0.75rem; align-items: center; flex-wrap: wrap; }
  .search-input { flex: 1; min-width: 200px; padding: 0.5rem 0.75rem; border: 1px solid var(--btn-border); border-radius: 8px; background: var(--bg); color: var(--text); font-size: 0.9rem; outline: none; transition: border-color 0.15s; }
  .search-input:focus { border-color: var(--accent); }
  .search-input::placeholder { color: var(--text-muted); }
  .filter-pills { display: flex; gap: 0.4rem; flex-wrap: wrap; }
  .filter-pill { padding: 0.25rem 0.6rem; border: 1px solid var(--btn-border); border-radius: 20px; background: none; color: var(--text-secondary); font-size: 0.78rem; cursor: pointer; transition: all 0.15s; white-space: nowrap; }
  .filter-pill:hover { background: var(--hover-bg); color: var(--text); }
  .filter-pill.active { background: var(--accent); color: #fff; border-color: var(--accent); }
  .filter-divider { width: 1px; height: 1.5rem; background: var(--border); flex-shrink: 0; }
  .view-toggle { padding: 0.3rem 0.5rem; border: 1px solid var(--btn-border); border-radius: 6px; background: none; color: var(--text-secondary); cursor: pointer; font-size: 0.9rem; transition: all 0.15s; }
  .view-toggle:hover { background: var(--hover-bg); color: var(--text); }
  .view-toggle.active { background: var(--pill-bg); color: var(--text); }
  .no-results { text-align: center; padding: 3rem 1rem; color: var(--text-muted); font-size: 1rem; display: none; }

  /* Content area */
  .page-content { max-width: 1200px; margin: 0 auto; padding: 1.5rem; }

  /* File group */
  .file-group { margin-bottom: 2rem; }
  .file-group-header { display: flex; align-items: center; gap: 0.75rem; margin-bottom: 0.75rem; padding-bottom: 0.4rem; border-bottom: 2px solid var(--border); }
  .file-group-header h2 { font-size: 1.15rem; margin: 0; color: var(--heading); font-weight: 600; }
  .group-date { font-weight: 400; color: var(--text-muted); font-size: 0.9em; }
  .file-group-count { font-size: 0.78rem; color: var(--text-muted); background: var(--pill-bg); padding: 0.15rem 0.5rem; border-radius: 10px; }

  /* Card grid */
  .card-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 0.75rem; }

  /* Card */
  .card { display: flex; flex-direction: column; padding: 0; border: 1px solid var(--border); border-radius: 10px; background: var(--sidebar-bg); text-decoration: none; color: var(--text); transition: all 0.2s ease; position: relative; overflow: hidden; }
  .card::before { content: ''; position: absolute; inset: 0; border-radius: 10px; opacity: 0; background: linear-gradient(135deg, color-mix(in srgb, var(--accent) 8%, transparent), transparent); transition: opacity 0.2s; pointer-events: none; }
  .card:hover { border-color: var(--accent); transform: translateY(-2px); box-shadow: 0 4px 16px rgba(0,0,0,0.08); }
  .card:hover::before { opacity: 1; }
  .card.hidden { display: none; }

  .card-thumb { width: 100%; aspect-ratio: 16/9; overflow: hidden; }
  .card-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; border-radius: 9px 9px 0 0; }

  .card-body { padding: 1rem 1.15rem; }
  .card-header { margin-bottom: 0.4rem; }
  .card-title { font-size: 1rem; font-weight: 600; margin: 0; line-height: 1.3; color: var(--text); }

  .card-summary { font-size: 0.85rem; color: var(--text-secondary); margin: 0 0 0.6rem; line-height: 1.5; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }

  .card-pills { display: flex; gap: 0.35rem; flex-wrap: wrap; margin-bottom: 0.5rem; }
  .pill { padding: 0.15rem 0.5rem; border-radius: 12px; font-size: 0.72rem; font-weight: 500; letter-spacing: 0.02em; text-transform: uppercase; }
  .pill-style { background: color-mix(in srgb, var(--accent) 15%, var(--pill-bg)); color: var(--accent); }
  .pill-model { background: var(--pill-bg); color: var(--pill-text); }
  .pill-tag { background: color-mix(in srgb, #10b981 15%, var(--pill-bg)); color: #10b981; }

  .card-meta { display: flex; gap: 0.75rem; flex-wrap: wrap; font-size: 0.78rem; color: var(--text-muted); }
  .meta-item { white-space: nowrap; }
  .meta-actions { color: var(--accent); font-weight: 500; }

  /* Table view */
  .table-view { display: none; width: 100%; border-collapse: collapse; }
  .table-view.active { display: table; }
  .table-view th { text-align: left; padding: 0.5rem 0.75rem; font-size: 0.78rem; font-weight: 600; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.04em; border-bottom: 2px solid var(--border); white-space: nowrap; cursor: pointer; user-select: none; }
  .table-view th:hover { color: var(--text); }
  .table-view th .sort-icon { margin-left: 0.3rem; font-size: 0.7rem; }
  .table-view td { padding: 0.6rem 0.75rem; border-bottom: 1px solid var(--border); font-size: 0.88rem; vertical-align: middle; }
  .table-view tr:hover td { background: var(--hover-bg); }
  .table-view tr.hidden { display: none; }
  .table-view a { color: var(--accent); text-decoration: none; font-weight: 500; }
  .table-view a:hover { text-decoration: underline; }
  .table-view .pill { font-size: 0.68rem; }

  .cards-wrapper { }
  .cards-wrapper.hidden-view { display: none; }

  @media (max-width: 640px) {
    .page-header { padding: 1.25rem 1rem 0; }
    .toolbar { padding: 0.75rem 1rem; }
    .page-content { padding: 1rem; }
    .card-grid { grid-template-columns: 1fr; }
    .header-top h1 { font-size: 1.5rem; }
    .stats-bar { gap: 1rem; }
    .search-input { min-width: 150px; }
  }
</style>
</head>
<body>`);

  // Header
  parts.push('<div class="page-header">');
  parts.push('<div class="header-top">');
  parts.push('<h1>Briefs</h1>');
  parts.push(buildThemeToggleButton());
  parts.push('</div>');
  parts.push(`<div class="stats-bar">${buildStatsHtml(briefs)}</div>`);
  parts.push('</div>');

  // Toolbar: search + filter pills + view toggle
  parts.push('<div class="toolbar">');
  parts.push('<div class="search-row">');
  parts.push(
    '<input type="text" class="search-input" id="search" placeholder="Search briefs..." autocomplete="off">',
  );
  if (styles.length > 1) {
    parts.push('<div class="filter-pills" id="style-filters">');
    for (const s of styles) {
      parts.push(
        `<button class="filter-pill" data-filter-style="${escapeHtml(s)}">${escapeHtml(s)}</button>`,
      );
    }
    parts.push('</div>');
  }
  if (models.length > 1) {
    if (styles.length > 1) parts.push('<div class="filter-divider"></div>');
    parts.push('<div class="filter-pills" id="model-filters">');
    for (const m of models) {
      parts.push(
        `<button class="filter-pill" data-filter-model="${escapeHtml(m)}">${escapeHtml(m)}</button>`,
      );
    }
    parts.push('</div>');
  }
  if (tags.length > 0) {
    if (styles.length > 1 || models.length > 1) parts.push('<div class="filter-divider"></div>');
    parts.push('<div class="filter-pills" id="tag-filters">');
    for (const t of tags) {
      parts.push(
        `<button class="filter-pill" data-filter-tag="${escapeHtml(t)}">${escapeHtml(t)}</button>`,
      );
    }
    parts.push('</div>');
  }
  parts.push('<div class="filter-divider"></div>');
  parts.push(
    '<button class="view-toggle active" id="view-grid" title="Card view">&#9638;</button>',
  );
  parts.push('<button class="view-toggle" id="view-table" title="Table view">&#9776;</button>');
  parts.push('</div>');
  parts.push('</div>');

  // Content
  parts.push('<div class="page-content">');
  parts.push('<div id="no-results" class="no-results">No briefs match your filters</div>');

  // Cards view
  parts.push('<div class="cards-wrapper" id="cards-view">');
  const groups = groupByFile(briefs);
  for (const [name, entries] of groups) {
    const sorted = sortByModelReliability(entries, modelOrder);
    const best = sorted[0];
    const nameDate = parseNameAsDate(name);
    const dateStr = nameDate
      ? formatGroupDateTime(nameDate, best.briefData.meta.durationSeconds)
      : formatGroupDate(best.briefData.meta.generatedAt);
    const dateSpan = dateStr
      ? ` <span class="group-date">\u2014 ${escapeHtml(dateStr)}</span>`
      : '';

    parts.push(
      `<div class="file-group" data-group="${escapeHtml(name)}" data-title="${escapeHtml(best.title)}" data-date="${escapeHtml(dateStr)}">`,
    );
    parts.push('<div class="file-group-header">');
    parts.push(`<h2>${escapeHtml(best.title)}${dateSpan}</h2>`);
    parts.push(`<span class="file-group-count">${sorted.length}</span>`);
    parts.push('</div>');
    parts.push('<div class="card-grid">');
    for (const brief of sorted) {
      parts.push(buildCardHtml(brief));
    }
    parts.push('</div>');
    parts.push('</div>');
  }
  parts.push('</div>');

  // Table view
  parts.push('<table class="table-view" id="table-view">');
  parts.push('<thead><tr>');
  parts.push('<th data-sort="file">File <span class="sort-icon"></span></th>');
  parts.push('<th data-sort="title">Title <span class="sort-icon"></span></th>');
  parts.push('<th data-sort="style">Style <span class="sort-icon"></span></th>');
  parts.push('<th data-sort="model">Model <span class="sort-icon"></span></th>');
  parts.push('<th data-sort="duration">Duration <span class="sort-icon"></span></th>');
  parts.push('<th data-sort="words">Words <span class="sort-icon"></span></th>');
  parts.push('</tr></thead>');
  parts.push('<tbody>');
  for (const brief of briefs) {
    const d = brief.briefData;
    const dur = d.meta.durationSeconds || 0;
    const words = d.meta.wordCount || 0;
    const rowTags = d.tags ? d.tags.join(',') : '';
    parts.push(
      `<tr data-file="${escapeHtml(brief.name)}" data-model="${escapeHtml(brief.ollamaModel)}" data-style="${escapeHtml(d.meta.style)}" data-tags="${escapeHtml(rowTags)}" data-duration="${dur}" data-words="${words}">`,
    );
    parts.push(`<td>${escapeHtml(brief.name)}</td>`);
    parts.push(`<td><a href="${escapeHtml(brief.htmlFile)}">${escapeHtml(brief.title)}</a></td>`);
    parts.push(`<td><span class="pill pill-style">${escapeHtml(d.meta.style)}</span></td>`);
    parts.push(`<td><span class="pill pill-model">${escapeHtml(brief.ollamaModel)}</span></td>`);
    parts.push(`<td>${dur > 0 ? formatDuration(dur) : ''}</td>`);
    parts.push(`<td>${words > 0 ? words.toLocaleString('en-US') : ''}</td>`);
    parts.push('</tr>');
  }
  parts.push('</tbody>');
  parts.push('</table>');

  parts.push('</div>'); // page-content

  // Scripts
  const scripts: string[] = [];
  scripts.push(buildThemeToggleScript());
  scripts.push(buildFuzzySearchJS());

  scripts.push(`(function(){
var search=document.getElementById('search');
var cards=document.querySelectorAll('.card');
var tableRows=document.querySelectorAll('#table-view tbody tr');
var groups=document.querySelectorAll('.file-group');
var noResults=document.getElementById('no-results');
var stylePills=document.querySelectorAll('[data-filter-style]');
var modelPills=document.querySelectorAll('[data-filter-model]');
var tagPills=document.querySelectorAll('[data-filter-tag]');
var activeStyle='';
var activeModel='';
var activeTag='';

function applyFilters(){
  var q=search.value;
  var visibleCount=0;
  cards.forEach(function(c){
    var file=c.dataset.file||'';
    var model=c.dataset.model||'';
    var style=c.dataset.style||'';
    var cTags=c.dataset.tags||'';
    var title=(c.querySelector('.card-title')||{}).textContent||'';
    var summary=(c.querySelector('.card-summary')||{}).textContent||'';
    var textMatch=!q||fuzzyMatch(file,q)||fuzzyMatch(title,q)||fuzzyMatch(summary,q)||fuzzyMatch(model,q)||fuzzyMatch(cTags.replace(/,/g,' '),q);
    var styleMatch=!activeStyle||style===activeStyle;
    var modelMatch=!activeModel||model===activeModel;
    var tagMatch=!activeTag||cTags.split(',').indexOf(activeTag)!==-1;
    var show=textMatch&&styleMatch&&modelMatch&&tagMatch;
    c.classList.toggle('hidden',!show);
    if(show)visibleCount++;
  });
  tableRows.forEach(function(r){
    var file=r.dataset.file||'';
    var model=r.dataset.model||'';
    var style=r.dataset.style||'';
    var rTags=r.dataset.tags||'';
    var title=r.cells[1]?r.cells[1].textContent:'';
    var textMatch=!q||fuzzyMatch(file,q)||fuzzyMatch(title||'',q)||fuzzyMatch(model,q)||fuzzyMatch(rTags.replace(/,/g,' '),q);
    var styleMatch=!activeStyle||style===activeStyle;
    var modelMatch=!activeModel||model===activeModel;
    var tagMatch=!activeTag||rTags.split(',').indexOf(activeTag)!==-1;
    r.classList.toggle('hidden',!(textMatch&&styleMatch&&modelMatch&&tagMatch));
  });
  groups.forEach(function(g){
    var visibleCards=g.querySelectorAll('.card:not(.hidden)');
    var groupName=g.dataset.group||'';
    var groupTitle=g.dataset.title||'';
    var groupDate=g.dataset.date||'';
    var groupMatch=!q||fuzzyMatch(groupName,q)||fuzzyMatch(groupTitle,q)||fuzzyMatch(groupDate,q);
    if(groupMatch&&q&&visibleCards.length===0){
      g.querySelectorAll('.card').forEach(function(c){
        var styleMatch=!activeStyle||c.dataset.style===activeStyle;
        var modelMatch=!activeModel||c.dataset.model===activeModel;
        if(styleMatch&&modelMatch){c.classList.remove('hidden');visibleCount++;}
      });
      visibleCards=g.querySelectorAll('.card:not(.hidden)');
    }
    g.style.display=visibleCards.length?'':'none';
    var countEl=g.querySelector('.file-group-count');
    if(countEl)countEl.textContent=String(visibleCards.length);
  });
  noResults.style.display=visibleCount?'none':'block';
}

search.addEventListener('input',applyFilters);

stylePills.forEach(function(p){
  p.addEventListener('click',function(){
    var v=p.dataset.filterStyle;
    if(activeStyle===v){activeStyle='';p.classList.remove('active');}
    else{stylePills.forEach(function(x){x.classList.remove('active');});activeStyle=v;p.classList.add('active');}
    applyFilters();
  });
});

modelPills.forEach(function(p){
  p.addEventListener('click',function(){
    var v=p.dataset.filterModel;
    if(activeModel===v){activeModel='';p.classList.remove('active');}
    else{modelPills.forEach(function(x){x.classList.remove('active');});activeModel=v;p.classList.add('active');}
    applyFilters();
  });
});

tagPills.forEach(function(p){
  p.addEventListener('click',function(){
    var v=p.dataset.filterTag;
    if(activeTag===v){activeTag='';p.classList.remove('active');}
    else{tagPills.forEach(function(x){x.classList.remove('active');});activeTag=v;p.classList.add('active');}
    applyFilters();
  });
});

/* View toggle */
var cardsView=document.getElementById('cards-view');
var tableView=document.getElementById('table-view');
var btnGrid=document.getElementById('view-grid');
var btnTable=document.getElementById('view-table');
btnGrid.addEventListener('click',function(){
  cardsView.classList.remove('hidden-view');
  tableView.classList.remove('active');
  btnGrid.classList.add('active');
  btnTable.classList.remove('active');
});
btnTable.addEventListener('click',function(){
  cardsView.classList.add('hidden-view');
  tableView.classList.add('active');
  btnTable.classList.add('active');
  btnGrid.classList.remove('active');
});

/* Table sort */
var ths=document.querySelectorAll('#table-view th[data-sort]');
var sortCol='';
var sortAsc=true;
ths.forEach(function(th){
  th.addEventListener('click',function(){
    var col=th.dataset.sort;
    if(sortCol===col){sortAsc=!sortAsc;}else{sortCol=col;sortAsc=true;}
    ths.forEach(function(x){x.querySelector('.sort-icon').textContent='';});
    th.querySelector('.sort-icon').textContent=sortAsc?' \\u25B2':' \\u25BC';
    var tbody=document.querySelector('#table-view tbody');
    var rows=Array.from(tbody.querySelectorAll('tr'));
    rows.sort(function(a,b){
      var va,vb;
      if(col==='duration'){va=parseFloat(a.dataset.duration)||0;vb=parseFloat(b.dataset.duration)||0;}
      else if(col==='words'){va=parseFloat(a.dataset.words)||0;vb=parseFloat(b.dataset.words)||0;}
      else if(col==='file'){va=a.dataset.file||'';vb=b.dataset.file||'';}
      else if(col==='title'){va=(a.cells[1]?a.cells[1].textContent:'').toLowerCase();vb=(b.cells[1]?b.cells[1].textContent:'').toLowerCase();}
      else if(col==='style'){va=a.dataset.style||'';vb=b.dataset.style||'';}
      else if(col==='model'){va=a.dataset.model||'';vb=b.dataset.model||'';}
      else{va='';vb='';}
      if(typeof va==='number'&&typeof vb==='number')return sortAsc?va-vb:vb-va;
      if(va<vb)return sortAsc?-1:1;
      if(va>vb)return sortAsc?1:-1;
      return 0;
    });
    rows.forEach(function(r){tbody.appendChild(r);});
  });
});

/* Keyboard shortcut: focus search on / */
document.addEventListener('keydown',function(e){
  if(e.key==='/'&&document.activeElement!==search){e.preventDefault();search.focus();}
  if(e.key==='Escape'&&document.activeElement===search){search.blur();}
});
})();`);

  parts.push(`<script>${scripts.join('\n')}</script>`);
  parts.push('</body>');
  parts.push('</html>');

  return parts.join('\n');
}

export async function generateIndex(
  outputDir: string,
): Promise<{ mdFile: string; htmlFile: string; count: number }> {
  const briefs = await collectBriefs(outputDir);

  if (briefs.length === 0) {
    log.debug('No briefs found, skipping index generation');
    return { mdFile: '', htmlFile: '', count: 0 };
  }

  const mdFile = join(outputDir, 'index.md');
  const htmlFile = join(outputDir, 'index.html');

  const md = renderIndexMarkdown(briefs);
  await writeFile(mdFile, md, 'utf-8');

  const html = renderIndexHtml(briefs);
  await writeFile(htmlFile, html, 'utf-8');

  return { mdFile, htmlFile, count: briefs.length };
}

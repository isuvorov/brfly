import { basename, relative } from 'node:path';
import type { BriefData, SpriteSheetInfo, SrtBlock, TimestampedPoint } from '../types.js';

export function srtTimecodeToSeconds(timecode: string): number {
  const startPart = timecode.split('-->')[0].trim();
  const match = startPart.match(/(\d+):(\d+):(\d+)[,.](\d+)/);
  if (!match) return 0;
  return (
    parseInt(match[1], 10) * 3600 +
    parseInt(match[2], 10) * 60 +
    parseInt(match[3], 10) +
    parseInt(match[4], 10) / 1000
  );
}

export function srtTimecodeEndToSeconds(timecode: string): number {
  const endPart = timecode.split('-->')[1]?.trim();
  if (!endPart) return 0;
  const match = endPart.match(/(\d+):(\d+):(\d+)[,.](\d+)/);
  if (!match) return 0;
  return (
    parseInt(match[1], 10) * 3600 +
    parseInt(match[2], 10) * 60 +
    parseInt(match[3], 10) +
    parseInt(match[4], 10) / 1000
  );
}

export function formatShortTime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  if (h > 0) return `${h}:${mm}:${ss}`;
  return `${m}:${ss}`;
}

function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function getKeyPointText(point: string | TimestampedPoint): string {
  return typeof point === 'string' ? point : point.text;
}

function getKeyPointTimestamp(point: string | TimestampedPoint): string | undefined {
  return typeof point === 'string' ? undefined : point.timestamp;
}

function timestampToSeconds(ts: string): number {
  const parts = ts.split(':').map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return 0;
}

export function renderBriefMarkdown(
  data: BriefData,
  frameFiles: string[],
  srtFile: string | null,
  mp3File: string | null,
  srtBlocks: SrtBlock[],
  outputDir: string,
): string {
  const lines: string[] = [];

  lines.push(`# ${data.title}`);
  lines.push('');

  // Metadata line
  const metaParts: string[] = [];
  if (data.meta.durationSeconds)
    metaParts.push(`Duration: ${formatDuration(data.meta.durationSeconds)}`);
  if (data.meta.wordCount) metaParts.push(`Words: ${data.meta.wordCount}`);
  metaParts.push(`Style: ${data.meta.style}`);
  metaParts.push(`Model: ${data.meta.ollamaModel}`);
  lines.push(`> ${metaParts.join(' | ')}`);
  lines.push('');

  lines.push(data.summary);
  lines.push('');

  if (data.keyPoints && data.keyPoints.length > 0) {
    lines.push('## Key Points');
    lines.push('');
    for (const point of data.keyPoints) {
      const text = getKeyPointText(point);
      const ts = getKeyPointTimestamp(point);
      if (ts) {
        lines.push(`- [${ts}] ${text}`);
      } else {
        lines.push(`- ${text}`);
      }
    }
    lines.push('');
  }

  if (data.actionItems && data.actionItems.length > 0) {
    lines.push('## Action Items');
    lines.push('');
    for (const item of data.actionItems) {
      lines.push(`- ${item}`);
    }
    lines.push('');
  }

  // Meeting style sections
  if (data.participants && data.participants.length > 0) {
    lines.push('## Participants');
    lines.push('');
    for (const p of data.participants) {
      lines.push(`- ${p}`);
    }
    lines.push('');
  }

  if (data.decisions && data.decisions.length > 0) {
    lines.push('## Decisions');
    lines.push('');
    for (const d of data.decisions) {
      lines.push(`- ${d}`);
    }
    lines.push('');
  }

  if (data.followUps && data.followUps.length > 0) {
    lines.push('## Follow-ups');
    lines.push('');
    for (const f of data.followUps) {
      lines.push(`- ${f}`);
    }
    lines.push('');
  }

  // Lecture style sections
  if (data.outline && data.outline.length > 0) {
    lines.push('## Outline');
    lines.push('');
    for (const item of data.outline) {
      const ts = item.timestamp ? ` [${item.timestamp}]` : '';
      lines.push(`### ${item.heading}${ts}`);
      if (item.subpoints && item.subpoints.length > 0) {
        for (const sp of item.subpoints) {
          lines.push(`  - ${sp}`);
        }
      }
    }
    lines.push('');
  }

  if (data.definitions && data.definitions.length > 0) {
    lines.push('## Definitions');
    lines.push('');
    for (const def of data.definitions) {
      lines.push(`**${def.term}**: ${def.definition}`);
      lines.push('');
    }
  }

  if (frameFiles.length > 0) {
    lines.push('## Frames');
    lines.push('');
    for (const frame of frameFiles) {
      const rel = relative(outputDir, frame);
      const label = basename(frame, '.png');
      lines.push(`![${label}](${rel})`);
      lines.push('');
    }
  }

  if (srtBlocks.length > 0) {
    lines.push('## Subtitles');
    lines.push('');
    if (mp3File) {
      const mp3Rel = relative(outputDir, mp3File);
      lines.push(`Audio: [${basename(mp3File)}](${mp3Rel})`);
      lines.push('');
    }
    for (const block of srtBlocks) {
      const sec = srtTimecodeToSeconds(block.timecode);
      const ts = formatShortTime(sec);
      lines.push(`[${ts}] ${block.text}`);
    }
    lines.push('');
    if (srtFile) {
      const srtRel = relative(outputDir, srtFile);
      lines.push(`SRT: [${basename(srtFile)}](${srtRel})`);
      lines.push('');
    }
  } else if (srtFile) {
    const srtRel = relative(outputDir, srtFile);
    lines.push('## Subtitles');
    lines.push('');
    lines.push(`[${basename(srtFile)}](${srtRel})`);
    lines.push('');
  }

  return lines.join('\n');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Escapes text for a single-quoted JS string inside an inline <script>.
 * `<` becomes \x3c so LLM or transcript text containing `</script>` cannot close the block.
 */
export function escapeJsString(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/</g, '\\x3c')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function buildThemeCSS(): string {
  return `
  :root {
    --bg: #fff; --text: #1a1a1a; --text-secondary: #666; --text-muted: #999;
    --accent: #0066cc; --border: #eee; --hover-bg: #f0f0f0;
    --sidebar-bg: #f8f8f8; --sidebar-border: #e8e8e8;
    --active-bg: #e8f0fe; --seekbar-bg: #e0e0e0;
    --heading: #333; --heading-sub: #444; --dl-border: #eee;
    --btn-border: #ccc; --btn-hover: #f0f0f0;
    --thumb-border: #333; --pill-bg: #f0f0f0; --pill-text: #333; --pill-hover: #e0e0e0;
  }
  :root.dark {
    --bg: #1a1a2e; --text: #e0e0e0; --text-secondary: #999; --text-muted: #777;
    --accent: #6db3f2; --border: #333; --hover-bg: #2a2a4e;
    --sidebar-bg: #16162a; --sidebar-border: #2a2a4e;
    --active-bg: #2a3a5e; --seekbar-bg: #333;
    --heading: #ccc; --heading-sub: #bbb; --dl-border: #444;
    --btn-border: #555; --btn-hover: #2a2a4e;
    --thumb-border: #666; --pill-bg: #2a2a4e; --pill-text: #ccc; --pill-hover: #3a3a6e;
  }
  @media (prefers-color-scheme: dark) {
    :root:not(.light) {
      --bg: #1a1a2e; --text: #e0e0e0; --text-secondary: #999; --text-muted: #777;
      --accent: #6db3f2; --border: #333; --hover-bg: #2a2a4e;
      --sidebar-bg: #16162a; --sidebar-border: #2a2a4e;
      --active-bg: #2a3a5e; --seekbar-bg: #333;
      --heading: #ccc; --heading-sub: #bbb; --dl-border: #444;
      --btn-border: #555; --btn-hover: #2a2a4e;
      --thumb-border: #666; --pill-bg: #2a2a4e; --pill-text: #ccc; --pill-hover: #3a3a6e;
    }
  }`;
}

export function buildThemeScript(): string {
  return `<script>(function(){var t=localStorage.getItem('brfly-theme');if(t==='dark'||t==='light')document.documentElement.classList.add(t);})()</script>`;
}

export function buildThemeToggleButton(): string {
  return `<button class="theme-toggle" onclick="toggleTheme()" aria-label="Toggle theme" title="Toggle theme">&#9728;/&#9790;</button>`;
}

export function buildThemeToggleScript(): string {
  return `function toggleTheme(){var r=document.documentElement;var isDark=r.classList.contains('dark')||(!(r.classList.contains('light'))&&window.matchMedia('(prefers-color-scheme:dark)').matches);if(isDark){r.classList.remove('dark');r.classList.add('light');localStorage.setItem('brfly-theme','light');}else{r.classList.remove('light');r.classList.add('dark');localStorage.setItem('brfly-theme','dark');}}`;
}

function buildSidebar(
  sections: string[],
  hasActionItems: boolean,
  _actionItemsText: string,
  _reportText: string,
  srtFile: string | null,
  outputDir: string,
  hasSlackCopy: boolean,
): string {
  const parts: string[] = [];
  parts.push('<aside class="sidebar">');
  parts.push(buildThemeToggleButton());
  if (sections.length > 0) {
    parts.push('<nav class="sidebar-nav">');
    for (const s of sections) {
      const id = s
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      parts.push(`<a href="#${escapeHtml(id)}">${escapeHtml(s)}</a>`);
    }
    parts.push('</nav>');
  }
  parts.push('<div class="sidebar-divider"></div>');
  if (hasActionItems) {
    parts.push(
      `<button class="sidebar-btn" onclick="copyActions()" id="copy-actions-btn">&#128203; Copy actions</button>`,
    );
  }
  parts.push(
    `<button class="sidebar-btn" onclick="copyReport()" id="copy-report-btn">&#128203; Copy report</button>`,
  );
  if (hasSlackCopy) {
    parts.push(
      `<button class="sidebar-btn" onclick="copySlack()" id="copy-slack-btn">&#128172; Copy to Slack</button>`,
    );
  }
  if (srtFile) {
    const srtRel = relative(outputDir, srtFile);
    parts.push(
      `<a class="sidebar-btn srt-download" href="${escapeHtml(srtRel)}" download>&#128190; ${escapeHtml(basename(srtFile))}</a>`,
    );
  }
  parts.push('</aside>');
  return parts.join('\n');
}

export function buildSlackText(data: BriefData): string {
  const lines: string[] = [];

  lines.push(`*${data.title}*`);
  lines.push('');

  const summaryParagraphs = data.summary.split(/\n\n+/).filter(Boolean);
  for (const para of summaryParagraphs) {
    lines.push(para.trim());
    lines.push('');
  }

  if (data.keyPoints && data.keyPoints.length > 0) {
    lines.push('*\ud83d\udccc Key Points*');
    for (const point of data.keyPoints) {
      const text = getKeyPointText(point);
      lines.push(`\u2022 ${text}`);
    }
    lines.push('');
  }

  if (data.actionItems && data.actionItems.length > 0) {
    lines.push('*\u2705 Action Items*');
    for (const item of data.actionItems) {
      lines.push(`\u2022 ${item}`);
    }
    lines.push('');
  }

  if (data.participants && data.participants.length > 0) {
    lines.push('*\ud83d\udc65 Participants*');
    for (const p of data.participants) {
      lines.push(`\u2022 ${p}`);
    }
    lines.push('');
  }

  if (data.decisions && data.decisions.length > 0) {
    lines.push('*\u2714\ufe0f Decisions*');
    for (const d of data.decisions) {
      lines.push(`\u2022 ${d}`);
    }
    lines.push('');
  }

  if (data.followUps && data.followUps.length > 0) {
    lines.push('*\ud83d\udccb Follow-ups*');
    for (const f of data.followUps) {
      lines.push(`\u2022 ${f}`);
    }
    lines.push('');
  }

  if (data.outline && data.outline.length > 0) {
    lines.push('*\ud83d\udcd6 Outline*');
    for (const item of data.outline) {
      lines.push(`\u2022 ${item.heading}`);
      if (item.subpoints && item.subpoints.length > 0) {
        for (const sp of item.subpoints) {
          lines.push(`  \u2022 ${sp}`);
        }
      }
    }
    lines.push('');
  }

  if (data.definitions && data.definitions.length > 0) {
    lines.push('*\ud83d\udcda Definitions*');
    for (const def of data.definitions) {
      lines.push(`\u2022 *${def.term}*: ${def.definition}`);
    }
    lines.push('');
  }

  return lines.join('\n').trimEnd();
}

export function buildSlackHtml(data: BriefData): string {
  const parts: string[] = [];

  parts.push(`<b>${escapeHtml(data.title)}</b><br><br>`);

  const summaryParagraphs = data.summary.split(/\n\n+/).filter(Boolean);
  for (const para of summaryParagraphs) {
    parts.push(`${escapeHtml(para.trim())}<br><br>`);
  }

  if (data.keyPoints && data.keyPoints.length > 0) {
    parts.push(`<b>\ud83d\udccc Key Points</b><br>`);
    parts.push('<ul>');
    for (const point of data.keyPoints) {
      parts.push(`<li>${escapeHtml(getKeyPointText(point))}</li>`);
    }
    parts.push('</ul>');
  }

  if (data.actionItems && data.actionItems.length > 0) {
    parts.push(`<b>\u2705 Action Items</b><br>`);
    parts.push('<ul>');
    for (const item of data.actionItems) {
      parts.push(`<li>${escapeHtml(item)}</li>`);
    }
    parts.push('</ul>');
  }

  if (data.participants && data.participants.length > 0) {
    parts.push(`<b>\ud83d\udc65 Participants</b><br>`);
    parts.push('<ul>');
    for (const p of data.participants) {
      parts.push(`<li>${escapeHtml(p)}</li>`);
    }
    parts.push('</ul>');
  }

  if (data.decisions && data.decisions.length > 0) {
    parts.push(`<b>\u2714\ufe0f Decisions</b><br>`);
    parts.push('<ul>');
    for (const d of data.decisions) {
      parts.push(`<li>${escapeHtml(d)}</li>`);
    }
    parts.push('</ul>');
  }

  if (data.followUps && data.followUps.length > 0) {
    parts.push(`<b>\ud83d\udccb Follow-ups</b><br>`);
    parts.push('<ul>');
    for (const f of data.followUps) {
      parts.push(`<li>${escapeHtml(f)}</li>`);
    }
    parts.push('</ul>');
  }

  if (data.outline && data.outline.length > 0) {
    parts.push(`<b>\ud83d\udcd6 Outline</b><br>`);
    parts.push('<ul>');
    for (const item of data.outline) {
      parts.push(`<li><b>${escapeHtml(item.heading)}</b>`);
      if (item.subpoints && item.subpoints.length > 0) {
        parts.push('<ul>');
        for (const sp of item.subpoints) {
          parts.push(`<li>${escapeHtml(sp)}</li>`);
        }
        parts.push('</ul>');
      }
      parts.push('</li>');
    }
    parts.push('</ul>');
  }

  if (data.definitions && data.definitions.length > 0) {
    parts.push(`<b>\ud83d\udcda Definitions</b><br>`);
    parts.push('<ul>');
    for (const def of data.definitions) {
      parts.push(`<li><b>${escapeHtml(def.term)}</b>: ${escapeHtml(def.definition)}</li>`);
    }
    parts.push('</ul>');
  }

  return parts.join('');
}

export function renderBriefHtml(
  data: BriefData,
  frameFiles: string[],
  srtFile: string | null,
  mp3File: string | null,
  srtBlocks: SrtBlock[],
  outputDir: string,
  spriteSheet?: SpriteSheetInfo | null,
): string {
  const parts: string[] = [];

  // Collect section names for sidebar navigation (no Frames in sidebar)
  const sections: string[] = [];
  if (data.keyPoints && data.keyPoints.length > 0) sections.push('Key Points');
  if (data.actionItems && data.actionItems.length > 0) sections.push('Action Items');
  if (data.participants && data.participants.length > 0) sections.push('Participants');
  if (data.decisions && data.decisions.length > 0) sections.push('Decisions');
  if (data.followUps && data.followUps.length > 0) sections.push('Follow-ups');
  if (data.outline && data.outline.length > 0) sections.push('Outline');
  if (data.definitions && data.definitions.length > 0) sections.push('Definitions');

  const hasMp3Player = !!(mp3File && srtBlocks.length > 0);
  const hasSpriteSheet = !!(spriteSheet && mp3File);
  const useRichPlayer = hasSpriteSheet;
  const hasRightPanel = srtBlocks.length > 0 || hasSpriteSheet;
  const hasActionItems = !!(data.actionItems && data.actionItems.length > 0);

  // Generate report text for copy
  const reportText = renderBriefMarkdown(data, frameFiles, srtFile, mp3File, srtBlocks, outputDir);
  const actionItemsText = data.actionItems ? data.actionItems.join('\n') : '';
  const slackText = buildSlackText(data);
  const slackHtml = buildSlackHtml(data);

  // Escape strings for embedding in JS

  const bodyClass = hasRightPanel ? '' : ' class="no-right-panel"';

  parts.push(`<!DOCTYPE html>
<html lang="${escapeHtml(data.meta.lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(data.title)}</title>
${buildThemeScript()}
<style>
  ${buildThemeCSS()}
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; line-height: 1.6; margin: 0; padding: 0; color: var(--text); background: var(--bg); display: grid; grid-template-columns: 220px 1fr 340px; min-height: 100vh; }
  body.no-right-panel { grid-template-columns: 220px 1fr; }
  .sidebar { position: sticky; top: 0; height: 100vh; overflow-y: auto; background: var(--sidebar-bg); border-right: 1px solid var(--sidebar-border); padding: 1rem 0.75rem; display: flex; flex-direction: column; gap: 0.5rem; }
  .sidebar-nav { display: flex; flex-direction: column; gap: 0.2rem; }
  .sidebar-nav a { display: block; padding: 0.3rem 0.6rem; border-radius: 6px; color: var(--text); text-decoration: none; font-size: 0.85rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sidebar-nav a:hover { background: var(--hover-bg); }
  .sidebar-divider { height: 1px; background: var(--border); margin: 0.5rem 0; }
  .sidebar-btn { display: block; width: 100%; padding: 0.4rem 0.6rem; border: 1px solid var(--btn-border); border-radius: 6px; background: none; color: var(--text); text-decoration: none; font-size: 0.82rem; cursor: pointer; text-align: left; }
  .sidebar-btn:hover { background: var(--hover-bg); }
  .theme-toggle { background: none; border: 1px solid var(--btn-border); border-radius: 6px; padding: 0.3rem 0.6rem; cursor: pointer; font-size: 1rem; color: var(--text); width: 100%; text-align: center; margin-bottom: 0.3rem; }
  .theme-toggle:hover { background: var(--hover-bg); }
  .content { padding: 2rem 2rem 6rem; overflow-y: auto; min-width: 0; }
  h1 { font-size: 1.8rem; margin-bottom: 0.5rem; }
  h2 { font-size: 1.3rem; margin-top: 2rem; color: var(--heading); border-bottom: 1px solid var(--border); padding-bottom: 0.3rem; }
  h3 { font-size: 1.1rem; margin-top: 1rem; color: var(--heading-sub); }
  p { margin: 0.8rem 0; }
  ul { padding-left: 1.5rem; }
  li { margin: 0.3rem 0; }
  .meta { font-size: 0.85rem; color: var(--text-secondary); margin-bottom: 1.5rem; }
  .meta span { margin-right: 1rem; }
  a { color: var(--accent); }
  .right-panel { position: sticky; top: 0; height: 100vh; overflow: hidden; border-left: 1px solid var(--border); display: flex; flex-direction: column; }
  #active-frame { width: 100%; aspect-ratio: 16/9; background-repeat: no-repeat; cursor: pointer; flex-shrink: 0; border-bottom: 1px solid var(--border); }
  #active-frame.hidden { display: none; }
  .subtitles-panel { flex: 1; overflow-y: auto; padding: 0.5rem; }
  .subtitles-panel p { margin: 0.2rem 0; padding: 0.15rem 0.3rem; line-height: 1.6; font-size: 0.9rem; border-radius: 3px; }
  .ts { color: var(--accent); cursor: pointer; text-decoration: none; font-variant-numeric: tabular-nums; font-size: 0.85em; margin-right: 0.4em; }
  .ts:hover { text-decoration: underline; }
  .sub-line.active { background: var(--active-bg); }
  .srt-link { margin-top: 1rem; font-size: 0.85rem; color: var(--text-secondary); }
  .audio-bar { position: sticky; bottom: 0; background: var(--bg); padding: 0.5rem 1rem 0.3rem; z-index: 10; border-top: 1px solid var(--border); }
  .player-controls { display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.3rem; }
  .play-btn { background: none; border: 1px solid var(--btn-border); border-radius: 4px; padding: 0.2rem 0.6rem; cursor: pointer; font-size: 1rem; color: var(--text); }
  .play-btn:hover { background: var(--hover-bg); }
  .time-display { font-size: 0.85rem; color: var(--text-secondary); font-variant-numeric: tabular-nums; }
  .seekbar { position: relative; height: 8px; background: var(--seekbar-bg); border-radius: 4px; cursor: pointer; margin-bottom: 0.3rem; flex: 1; }
  .seekbar-fill { height: 100%; background: var(--accent); border-radius: 4px; width: 0; pointer-events: none; }
  .thumb-preview { display: none; position: absolute; bottom: 14px; border: 2px solid var(--thumb-border); border-radius: 4px; pointer-events: none; background-repeat: no-repeat; }
  dl { margin: 0.5rem 0; padding-left: 1rem; border-left: 3px solid var(--dl-border); }
  dt { font-weight: 600; margin-top: 0.5rem; color: var(--heading); }
  dd { margin: 0 0 0.5rem 0; color: var(--text-secondary); }
  .kp-ts { font-size: 0.85em; color: var(--accent); cursor: pointer; text-decoration: none; margin-right: 0.3em; font-variant-numeric: tabular-nums; }
  .kp-ts:hover { text-decoration: underline; }
  #fullscreen-overlay { display: none; position: fixed; inset: 0; z-index: 1000; background: rgba(0,0,0,0.92); justify-content: center; align-items: center; flex-direction: column; cursor: pointer; }
  #fullscreen-overlay.open { display: flex; }
  #fullscreen-overlay .close-btn { position: absolute; top: 1rem; right: 1.5rem; color: #fff; font-size: 2rem; background: none; border: none; cursor: pointer; }
  #fullscreen-frame { max-width: 960px; max-height: 540px; width: 90vw; aspect-ratio: 16/9; background-repeat: no-repeat; border-radius: 4px; }
  #fullscreen-caption { color: #fff; margin-top: 1rem; font-size: 1.1rem; text-align: center; max-width: 800px; }
  .hamburger { display: none; position: fixed; top: 0.5rem; left: 0.5rem; z-index: 100; background: var(--bg); border: 1px solid var(--btn-border); border-radius: 6px; padding: 0.3rem 0.6rem; cursor: pointer; font-size: 1.2rem; color: var(--text); }
  @media (max-width: 768px) {
    body { display: block; }
    body.no-right-panel { display: block; }
    .sidebar { position: fixed; left: -260px; top: 0; width: 250px; height: 100vh; z-index: 50; transition: left 0.2s; }
    .sidebar.open { left: 0; }
    .hamburger { display: block; }
    .content { padding: 2rem 1rem 6rem; }
    .right-panel { position: static; width: 100%; height: auto; border-left: none; border-top: 1px solid var(--border); }
    .subtitles-panel { max-height: 60vh; }
    #active-frame { max-height: 200px; }
  }
</style>
</head>
<body${bodyClass}>`);

  // Hamburger for mobile
  parts.push(
    `<button class="hamburger" onclick="document.querySelector('.sidebar').classList.toggle('open')" aria-label="Menu">&#9776;</button>`,
  );

  // Sidebar
  const sidebar = buildSidebar(
    sections,
    hasActionItems,
    actionItemsText,
    reportText,
    srtFile,
    outputDir,
    true,
  );
  parts.push(sidebar);

  // Main content area
  parts.push('<main class="content">');
  parts.push(`<h1>${escapeHtml(data.title)}</h1>`);

  // Meta with duration/wordcount
  const metaSpans: string[] = [];
  if (data.meta.durationSeconds)
    metaSpans.push(`<span>${formatDuration(data.meta.durationSeconds)}</span>`);
  if (data.meta.wordCount) metaSpans.push(`<span>${data.meta.wordCount} words</span>`);
  metaSpans.push(`<span>Style: ${escapeHtml(data.meta.style)}</span>`);
  metaSpans.push(`<span>Model: ${escapeHtml(data.meta.ollamaModel)}</span>`);
  metaSpans.push(`<span>Whisper: ${escapeHtml(data.meta.whisperModel)}</span>`);
  metaSpans.push(`<span>${escapeHtml(data.meta.generatedAt)}</span>`);
  parts.push(`<div class="meta">${metaSpans.join('')}</div>`);

  const summaryParagraphs = data.summary.split(/\n\n+/).filter(Boolean);
  for (const para of summaryParagraphs) {
    parts.push(`<p>${escapeHtml(para.trim())}</p>`);
  }

  if (data.keyPoints && data.keyPoints.length > 0) {
    parts.push('<h2 id="key-points">Key Points</h2>');
    parts.push('<ul>');
    for (const point of data.keyPoints) {
      const text = getKeyPointText(point);
      const ts = getKeyPointTimestamp(point);
      if (ts && hasMp3Player) {
        const sec = timestampToSeconds(ts);
        parts.push(
          `<li><a href="#" class="kp-ts" onclick="seek(${sec});return false">[${escapeHtml(ts)}]</a> ${escapeHtml(text)}</li>`,
        );
      } else if (ts) {
        parts.push(`<li><span class="kp-ts">[${escapeHtml(ts)}]</span> ${escapeHtml(text)}</li>`);
      } else {
        parts.push(`<li>${escapeHtml(text)}</li>`);
      }
    }
    parts.push('</ul>');
  }

  if (data.actionItems && data.actionItems.length > 0) {
    parts.push('<h2 id="action-items">Action Items</h2>');
    parts.push('<ul>');
    for (const item of data.actionItems) {
      parts.push(`<li>${escapeHtml(item)}</li>`);
    }
    parts.push('</ul>');
  }

  // Meeting style sections
  if (data.participants && data.participants.length > 0) {
    parts.push('<h2 id="participants">Participants</h2>');
    parts.push('<ul>');
    for (const p of data.participants) {
      parts.push(`<li>${escapeHtml(p)}</li>`);
    }
    parts.push('</ul>');
  }

  if (data.decisions && data.decisions.length > 0) {
    parts.push('<h2 id="decisions">Decisions</h2>');
    parts.push('<ul>');
    for (const d of data.decisions) {
      parts.push(`<li>${escapeHtml(d)}</li>`);
    }
    parts.push('</ul>');
  }

  if (data.followUps && data.followUps.length > 0) {
    parts.push('<h2 id="follow-ups">Follow-ups</h2>');
    parts.push('<ul>');
    for (const f of data.followUps) {
      parts.push(`<li>${escapeHtml(f)}</li>`);
    }
    parts.push('</ul>');
  }

  // Lecture style sections
  if (data.outline && data.outline.length > 0) {
    parts.push('<h2 id="outline">Outline</h2>');
    for (const item of data.outline) {
      const ts = item.timestamp;
      if (ts && hasMp3Player) {
        const sec = timestampToSeconds(ts);
        parts.push(
          `<h3><a href="#" class="kp-ts" onclick="seek(${sec});return false">[${escapeHtml(ts)}]</a> ${escapeHtml(item.heading)}</h3>`,
        );
      } else if (ts) {
        parts.push(
          `<h3><span class="kp-ts">[${escapeHtml(ts)}]</span> ${escapeHtml(item.heading)}</h3>`,
        );
      } else {
        parts.push(`<h3>${escapeHtml(item.heading)}</h3>`);
      }
      if (item.subpoints && item.subpoints.length > 0) {
        parts.push('<ul>');
        for (const sp of item.subpoints) {
          parts.push(`<li>${escapeHtml(sp)}</li>`);
        }
        parts.push('</ul>');
      }
    }
  }

  if (data.definitions && data.definitions.length > 0) {
    parts.push('<h2 id="definitions">Definitions</h2>');
    parts.push('<dl>');
    for (const def of data.definitions) {
      parts.push(`<dt>${escapeHtml(def.term)}</dt>`);
      parts.push(`<dd>${escapeHtml(def.definition)}</dd>`);
    }
    parts.push('</dl>');
  }

  // Audio bar (sticky bottom in content) — no Frames section in main
  if (useRichPlayer) {
    const mp3Rel = relative(outputDir, mp3File!);
    const spriteRel = relative(outputDir, spriteSheet!.filePath);
    const si = spriteSheet!;

    parts.push(`<div class="audio-bar">`);
    parts.push(`<audio id="player" preload="metadata" src="${escapeHtml(mp3Rel)}"></audio>`);
    parts.push(`<div class="player-controls">`);
    parts.push(`<button id="play-btn" class="play-btn" aria-label="Play">&#9654;</button>`);
    parts.push(`<div id="seekbar" class="seekbar">`);
    parts.push(`<div id="seekbar-fill" class="seekbar-fill"></div>`);
    parts.push(
      `<div id="thumb-preview" class="thumb-preview" style="width:${si.thumbWidth}px;height:${si.thumbHeight}px;background-image:url('${escapeHtml(spriteRel)}');background-size:${si.cols * si.thumbWidth}px ${si.rows * si.thumbHeight}px;"></div>`,
    );
    parts.push(`</div>`);
    parts.push(`<span id="time-display" class="time-display">0:00 / 0:00</span>`);
    parts.push(`</div>`);
    parts.push(`</div>`);
  } else if (mp3File) {
    const mp3Rel = relative(outputDir, mp3File);
    parts.push(`<div class="audio-bar">`);
    parts.push(
      `<audio id="player" controls preload="metadata" src="${escapeHtml(mp3Rel)}" style="width:100%"></audio>`,
    );
    parts.push(`</div>`);
  }

  parts.push('</main>');

  // Right panel — subtitles + active frame
  if (hasRightPanel) {
    parts.push('<aside class="right-panel">');

    // Active frame (sprite preview) — background-size uses % so one cell fills width
    if (hasSpriteSheet) {
      const spriteRel = relative(outputDir, spriteSheet!.filePath);
      const si = spriteSheet!;
      parts.push(
        `<div id="active-frame" onclick="openFullscreen()" style="background-image:url('${escapeHtml(spriteRel)}');background-size:${si.cols * 100}% auto;background-position:0 0;"></div>`,
      );
    } else {
      parts.push(`<div id="active-frame" class="hidden"></div>`);
    }

    // Subtitles panel
    parts.push('<div class="subtitles-panel">');
    for (const block of srtBlocks) {
      const sec = srtTimecodeToSeconds(block.timecode);
      const endSec = srtTimecodeEndToSeconds(block.timecode);
      const ts = formatShortTime(sec);
      if (mp3File) {
        parts.push(
          `<p class="sub-line" data-time="${sec}" data-time-end="${endSec}"><a href="#" class="ts" onclick="seek(${sec});return false">[${escapeHtml(ts)}]</a> ${escapeHtml(block.text)}</p>`,
        );
      } else {
        parts.push(
          `<p class="sub-line" data-time="${sec}" data-time-end="${endSec}"><span class="ts">[${escapeHtml(ts)}]</span> ${escapeHtml(block.text)}</p>`,
        );
      }
    }
    parts.push('</div>');

    parts.push('</aside>');
  }

  // Fullscreen overlay
  if (hasSpriteSheet) {
    const spriteRel = relative(outputDir, spriteSheet!.filePath);
    const si = spriteSheet!;
    parts.push(`<div id="fullscreen-overlay" onclick="closeFullscreen()">`);
    parts.push(
      `<button class="close-btn" onclick="closeFullscreen()" aria-label="Close">&#10005;</button>`,
    );
    parts.push(
      `<div id="fullscreen-frame" style="background-image:url('${escapeHtml(spriteRel)}');background-size:${si.cols * 100}% auto;background-position:0 0;" onclick="event.stopPropagation()"></div>`,
    );
    parts.push(`<div id="fullscreen-caption"></div>`);
    parts.push(`</div>`);
  }

  // Scripts
  const scripts: string[] = [];
  scripts.push(buildThemeToggleScript());

  // Copy functions
  scripts.push(`var REPORT_TEXT='${escapeJsString(reportText)}';`);
  scripts.push(`var ACTION_ITEMS='${escapeJsString(actionItemsText)}';`);
  scripts.push(`var SLACK_TEXT='${escapeJsString(slackText)}';`);
  scripts.push(`var SLACK_HTML='${escapeJsString(slackHtml)}';`);
  scripts.push(`function doCopy(text,btnId){
  var btn=document.getElementById(btnId);var orig=btn?btn.textContent:'';
  function done(){if(btn){btn.textContent='\u2705 Copied!';setTimeout(function(){btn.textContent=orig;},2000);}}
  if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(text).then(done).catch(function(){fallbackCopy(text);done();});}else{fallbackCopy(text);done();}
}
function fallbackCopy(text){var ta=document.createElement('textarea');ta.value=text;ta.style.position='fixed';ta.style.left='-9999px';document.body.appendChild(ta);ta.select();document.execCommand('copy');document.body.removeChild(ta);}
function copyReport(){doCopy(REPORT_TEXT,'copy-report-btn');}
function copyActions(){doCopy(ACTION_ITEMS,'copy-actions-btn');}
function copySlack(){
  var btn=document.getElementById('copy-slack-btn');var orig=btn?btn.textContent:'';
  function done(){if(btn){btn.textContent='\u2705 Copied!';setTimeout(function(){btn.textContent=orig;},2000);}}
  if(navigator.clipboard&&navigator.clipboard.write){
    var htmlBlob=new Blob([SLACK_HTML],{type:'text/html'});
    var textBlob=new Blob([SLACK_TEXT],{type:'text/plain'});
    var item=new ClipboardItem({'text/html':htmlBlob,'text/plain':textBlob});
    navigator.clipboard.write([item]).then(done).catch(function(){fallbackCopy(SLACK_TEXT);done();});
  }else{fallbackCopy(SLACK_TEXT);done();}
}`);

  if (useRichPlayer) {
    const si = spriteSheet!;
    scripts.push(`(function(){
var player=document.getElementById('player');
var playBtn=document.getElementById('play-btn');
var seekbar=document.getElementById('seekbar');
var seekbarFill=document.getElementById('seekbar-fill');
var thumbPreview=document.getElementById('thumb-preview');
var timeDisplay=document.getElementById('time-display');
var subLines=document.querySelectorAll('.sub-line');
var subsPanel=document.querySelector('.subtitles-panel');
var activeFrame=document.getElementById('active-frame');
var fsOverlay=document.getElementById('fullscreen-overlay');
var fsFrame=document.getElementById('fullscreen-frame');
var fsCaption=document.getElementById('fullscreen-caption');
var duration=${si.duration};
var frameCount=${si.frameCount};
var cols=${si.cols};
var tw=${si.thumbWidth};
var th=${si.thumbHeight};

function fmt(s){
  s=Math.floor(s);
  var h=Math.floor(s/3600),m=Math.floor((s%3600)/60),sec=s%60;
  var mm=String(m).padStart(2,'0'),ss=String(sec).padStart(2,'0');
  return h>0?h+':'+mm+':'+ss:m+':'+ss;
}

window.seek=function(t){player.currentTime=t;player.play();};

playBtn.onclick=function(){
  if(player.paused){player.play();}else{player.pause();}
};
player.onplay=function(){playBtn.innerHTML='&#9646;&#9646;';};
player.onpause=function(){playBtn.innerHTML='&#9654;';};

function getThumbBgPos(t){
  var fi=Math.min(frameCount-1,Math.floor(t/(duration/frameCount)));
  var col=fi%cols,row=Math.floor(fi/cols);
  return (-col*tw)+'px '+(-row*th)+'px';
}
function getScaledBgPos(t,el){
  var fi=Math.min(frameCount-1,Math.floor(t/(duration/frameCount)));
  var col=fi%cols,row=Math.floor(fi/cols);
  var w=el.clientWidth;
  var cellH=w*th/tw;
  return (-col*w)+'px '+(-row*cellH)+'px';
}

player.ontimeupdate=function(){
  var t=player.currentTime,d=player.duration||duration;
  seekbarFill.style.width=(t/d*100)+'%';
  timeDisplay.textContent=fmt(t)+' / '+fmt(d);
  if(activeFrame&&activeFrame.clientWidth)activeFrame.style.backgroundPosition=getScaledBgPos(t,activeFrame);
  if(fsOverlay&&fsOverlay.classList.contains('open')&&fsFrame&&fsFrame.clientWidth){fsFrame.style.backgroundPosition=getScaledBgPos(t,fsFrame);}
  var captionText='';
  for(var i=0;i<subLines.length;i++){
    var el=subLines[i];
    var st=parseFloat(el.dataset.time);
    var en=parseFloat(el.dataset.timeEnd);
    if(t>=st&&t<en){
      if(!el.classList.contains('active')){
        el.classList.add('active');
        if(subsPanel)el.scrollIntoView({behavior:'smooth',block:'nearest'});
      }
      captionText=el.textContent||'';
    }else{
      el.classList.remove('active');
    }
  }
  if(fsCaption&&fsOverlay&&fsOverlay.classList.contains('open'))fsCaption.textContent=captionText;
};

seekbar.onclick=function(e){
  var rect=seekbar.getBoundingClientRect();
  var ratio=(e.clientX-rect.left)/rect.width;
  player.currentTime=ratio*(player.duration||duration);
  player.play();
};

seekbar.onmousemove=function(e){
  var rect=seekbar.getBoundingClientRect();
  var ratio=Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width));
  var t=ratio*duration;
  thumbPreview.style.backgroundPosition=getThumbBgPos(t);
  thumbPreview.style.left=Math.max(0,Math.min(rect.width-tw,e.clientX-rect.left-tw/2))+'px';
  thumbPreview.style.display='block';
};
seekbar.onmouseleave=function(){thumbPreview.style.display='none';};
})();`);
  } else if (mp3File && srtBlocks.length > 0) {
    scripts.push(`(function(){
var player=document.getElementById('player');
var subLines=document.querySelectorAll('.sub-line');
var subsPanel=document.querySelector('.subtitles-panel');
window.seek=function(t){player.currentTime=t;player.play();};
player.ontimeupdate=function(){
  var t=player.currentTime;
  for(var i=0;i<subLines.length;i++){
    var el=subLines[i];
    var st=parseFloat(el.dataset.time);
    var en=parseFloat(el.dataset.timeEnd);
    if(t>=st&&t<en){
      if(!el.classList.contains('active')){
        el.classList.add('active');
        if(subsPanel)el.scrollIntoView({behavior:'smooth',block:'nearest'});
      }
    }else{
      el.classList.remove('active');
    }
  }
};
})();`);
  } else if (mp3File) {
    scripts.push(
      `var player=document.getElementById('player');function seek(t){if(player){player.currentTime=t;player.play();}}`,
    );
  }

  // Fullscreen functions
  if (hasSpriteSheet) {
    scripts.push(`function openFullscreen(){var o=document.getElementById('fullscreen-overlay');if(o)o.classList.add('open');}
function closeFullscreen(){var o=document.getElementById('fullscreen-overlay');if(o)o.classList.remove('open');}
document.addEventListener('keydown',function(e){if(e.key==='Escape')closeFullscreen();});`);
  }

  parts.push(`<script>${scripts.join('\n')}</script>`);

  parts.push('</body>');
  parts.push('</html>');

  return parts.join('\n');
}

import type { TranscriptionRequestLog } from '../types.js';
import { formatError } from './errors.js';

/**
 * Everything a long-lived brfly process prints: the startup banner, one line per request, one
 * line per lifecycle event, errors. All of it goes to **stderr** — stdout belongs to the MCP
 * protocol under `brfly mcp` and to transcripts under `brfly t`.
 *
 * Two audiences: a person at a terminal (banner with URLs, key and ready-made configs, a box of
 * the last requests redrawn in place) and a log file read back later (launchd, kubectl logs:
 * plain lines, no cursor tricks, never the key).
 */

const stream = process.stderr;

/** stderr is a terminal: the banner and the redrawn box are safe */
export const isInteractive = Boolean(stream.isTTY);

/**
 * Colour is a separate question from "is this a terminal": the daemon writes a file that is
 * read back through `tail`, where ANSI is wanted. FORCE_COLOR turns it on, NO_COLOR always wins.
 */
export const useColor = process.env.NO_COLOR
  ? false
  : process.env.FORCE_COLOR !== undefined && process.env.FORCE_COLOR !== '0'
    ? true
    : isInteractive;

const paint = (open: number, close: number) => (s: string) =>
  useColor ? `\x1b[${open}m${s}\x1b[${close}m` : s;
export const bold = paint(1, 22);
export const dim = paint(2, 22);
export const red = paint(31, 39);
export const green = paint(32, 39);
export const yellow = paint(33, 39);
export const blue = paint(34, 39);
export const magenta = paint(35, 39);
export const cyan = paint(36, 39);

export function stripAnsi(s: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escape codes
  return s.replace(/\x1b\[[0-9;]*m/g, '');
}

/** A log line never carries a key: not in a query, not in /mcp/auth/<key> */
export function maskSecrets(text: string): string {
  return text
    .replace(/([?&](?:token|key|api_?key)=)[^&\s]+/gi, '$1…')
    .replace(/(\/auth\/)[^/\s?]+/gi, '$1…');
}

export type RequestLogEntry = TranscriptionRequestLog;

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  return `${minutes}m${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}s`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function colorMethod(method: string): string {
  const padded = method.padEnd(6);
  if (method === 'GET') return green(padded);
  if (method === 'POST') return cyan(padded);
  if (method === 'DELETE') return red(padded);
  return dim(padded);
}

function colorStatus(status: number): string {
  const text = String(status);
  if (status < 300) return green(text);
  if (status < 400) return cyan(text);
  if (status < 500) return yellow(text);
  return red(text);
}

function compactArgs(args: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined || value === null) continue;
    parts.push(`${key}:${typeof value === 'string' ? value : JSON.stringify(value)}`);
  }
  return parts.length ? `{${parts.join(',')}}` : '';
}

/** What the request did, in words: `transcribe gigaam-precise voice.ogg 20 KB`, `mcp transcribe {path:…}` */
export function describeRequest(entry: RequestLogEntry): string {
  if (entry.tool) {
    const args = entry.toolArgs ? compactArgs(entry.toolArgs) : '';
    return maskSecrets(`mcp ${entry.tool}${args ? ` ${args}` : ''}`);
  }
  if (entry.file !== undefined) {
    const size = entry.bytes !== undefined ? ` ${formatBytes(entry.bytes)}` : '';
    return `transcribe ${entry.model ?? ''} ${entry.file}${size}`.replace(/\s+/g, ' ');
  }
  return maskSecrets(entry.path);
}

/** Speech details after the timing: audio length, ×realtime, time in the queue */
function speechDetails(entry: RequestLogEntry): string {
  if (!entry.audioSeconds) return '';
  const parts = [`${entry.audioSeconds.toFixed(1)}s audio`];
  const work = entry.ms - (entry.queuedMs ?? 0);
  if (work > 0) parts.push(`×${Math.round((entry.audioSeconds * 1000) / work)}`);
  if (entry.queuedMs && entry.queuedMs >= 1000)
    parts.push(`queued ${formatDuration(entry.queuedMs)}`);
  return dim(parts.join(' · '));
}

export function formatRequestLine(
  entry: RequestLogEntry,
  width = 56,
  now: Date = new Date(),
): string {
  const time = dim(now.toLocaleTimeString('en-GB', { hour12: false }));
  const what = describeRequest(entry);
  const shown = what.length > width ? `${what.slice(0, width - 1)}…` : what.padEnd(width);
  const status = entry.error && entry.status < 400 ? red('ERR') : colorStatus(entry.status);
  const ms = formatDuration(entry.ms);
  const duration = entry.ms < 1000 ? dim(ms) : entry.ms < 10_000 ? yellow(ms) : red(ms);
  const tail = [speechDetails(entry), entry.error ? red(maskSecrets(entry.error)) : '']
    .filter(Boolean)
    .join('  ');
  return `${time} ${colorMethod(entry.method)} ${shown} ${status} ${duration.padStart(6)}${tail ? `  ${tail}` : ''}`;
}

/** One line per lifecycle event: `12:00:01 started v0.2.0 · pid 123 · …` */
export function formatEvent(name: string, details: string[], now: Date = new Date()): string {
  const time = dim(now.toLocaleTimeString('en-GB', { hour12: false }));
  return `${time} ${bold(cyan(name.padEnd(7)))} ${details.filter(Boolean).join(dim(' · '))}`;
}

// ── The request box: the last requests, redrawn in place on a terminal ──────────────

const BOX_ROWS = 10;

class RequestBox {
  private lines: string[] = [];
  private drawn = false;
  private readonly inner: number;

  constructor(columns: number) {
    this.inner = Math.min(150, Math.max(70, columns - 6));
  }

  get width(): number {
    // time(8) method(6) status(3) duration(6) + spaces, the speech details go after
    return Math.max(30, this.inner - 70);
  }

  add(line: string) {
    this.lines.push(line);
    if (this.lines.length > BOX_ROWS) this.lines.shift();
    if (!this.drawn) {
      this.frame();
      this.drawn = true;
    }
    this.redraw();
  }

  /** Lines (errors, warnings) printed above the box without breaking it */
  above(lines: string[]) {
    if (!this.drawn) {
      for (const line of lines) stream.write(`${line}\n`);
      return;
    }
    const height = BOX_ROWS + 2;
    stream.write(`\x1b[${height}A`);
    for (let i = 0; i < height; i++) stream.write('\x1b[2K\n');
    stream.write(`\x1b[${height}A`);
    for (const line of lines) stream.write(`${line}\x1b[K\n`);
    this.frame();
    this.redraw();
  }

  private frame() {
    const label = '── Requests ';
    stream.write(`  ${dim(`┌${label}${'─'.repeat(this.inner + 2 - label.length)}┐`)}\n`);
    for (let i = 0; i < BOX_ROWS; i++)
      stream.write(`  ${dim('│')}${' '.repeat(this.inner + 2)}${dim('│')}\n`);
    stream.write(`  ${dim(`└${'─'.repeat(this.inner + 2)}┘`)}\n`);
  }

  private redraw() {
    stream.write(`\x1b[${BOX_ROWS + 1}A`);
    for (let i = 0; i < BOX_ROWS; i++) {
      let line = this.lines[i] ?? '';
      if (stripAnsi(line).length > this.inner)
        line = `${stripAnsi(line).slice(0, this.inner - 1)}…`;
      const pad = Math.max(0, this.inner - stripAnsi(line).length);
      stream.write(`\r  ${dim('│')} ${line}${' '.repeat(pad)} ${dim('│')}\x1b[K\n`);
    }
    stream.write(`\r  ${dim(`└${'─'.repeat(this.inner + 2)}┘`)}\x1b[K\n`);
  }
}

let box: RequestBox | null = null;

/** Draw requests in a box from now on (terminal only; call after the banner) */
export function startRequestBox(): void {
  if (isInteractive) box = new RequestBox(stream.columns || 100);
}

function write(line: string) {
  stream.write(`${useColor ? line : stripAnsi(line)}\n`);
}

export function logRequest(entry: RequestLogEntry): void {
  if (entry.quiet) return;
  if (box) {
    box.add(formatRequestLine(entry, box.width));
    return;
  }
  write(formatRequestLine(entry));
}

export function logEvent(name: string, ...details: string[]): void {
  const line = formatEvent(name, details);
  if (box) box.above([line]);
  else write(line);
}

/** Never throws, never breaks the box: errors are what the reader came for */
export function logError(label: string, err: unknown): void {
  try {
    const lines = [
      `  ${red('✗')} ${bold(label)}`,
      ...formatError(err)
        .split('\n')
        .map((line) => `    ${dim(line)}`),
    ];
    if (box) box.above(lines);
    else for (const line of lines) write(line);
  } catch {
    stream.write(`${label}: ${String(err)}\n`);
  }
}

/** Plain lines for the banner and hints */
export function print(line = ''): void {
  write(line);
}

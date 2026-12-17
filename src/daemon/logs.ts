import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { daemonPaths } from './paths.js';

export type LogStream = 'out' | 'err' | 'all';

export interface LogsOptions {
  follow?: boolean;
  lines?: number;
  stream?: LogStream;
  clear?: boolean;
  /** These exact files instead of this machine's defaults — the running server's own */
  files?: string[];
}

export function logFiles(stream: LogStream = 'all'): string[] {
  const paths = daemonPaths();
  if (stream === 'out') return [paths.outLog];
  if (stream === 'err') return [paths.errLog];
  return [paths.outLog, paths.errLog];
}

/** `-F`, not `-f`: following survives the rotation and a reinstall */
export function buildTailArgs(options: LogsOptions, files: string[]): string[] {
  return ['-n', String(options.lines ?? 50), ...(options.follow ? ['-F'] : []), ...files];
}

/** tail dies on a missing file and the daemon may not have written yet: best effort */
function ensureFiles(files: string[]) {
  try {
    mkdirSync(daemonPaths().logDir, { recursive: true });
  } catch {}
  for (const file of files) {
    if (existsSync(file)) continue;
    try {
      writeFileSync(file, '');
    } catch {}
  }
}

export async function runLogs(options: LogsOptions = {}): Promise<number> {
  const files = options.files?.length ? options.files : logFiles(options.stream);
  ensureFiles(files);
  if (options.clear) {
    for (const file of files) writeFileSync(file, '');
    process.stderr.write(`brfly: cleared ${files.join(', ')}\n`);
    return 0;
  }
  const present = files.filter((file) => existsSync(file));
  if (!present.length) {
    process.stderr.write(
      `brfly: no logs yet in ${dirname(files[0])} — the daemon writes them once installed ("brfly daemon")\n`,
    );
    return 1;
  }
  return new Promise((resolve) => {
    const child = spawn('tail', buildTailArgs(options, present), {
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    child.on('error', (err: Error) => {
      process.stderr.write(`brfly: could not run tail: ${err.message}\n`);
      resolve(1);
    });
    child.on('close', (code: number | null) => resolve(code ?? 0));
  });
}

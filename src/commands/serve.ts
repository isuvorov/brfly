import { existsSync } from 'node:fs';
import yargs from 'yargs';
import {
  DEFAULT_SERVE_HOST,
  DEFAULT_SERVE_MAX_MB,
  DEFAULT_SERVE_PORT,
  SERVE_COMMAND,
  SPEECH_MODELS_DIR,
} from '../config.js';
import { DEFAULT_SPEECH_MODEL, resolveModelName } from '../models/registry.js';
import { startTranscriptionServer } from '../server/transcriptionServer.js';
import { createGigaamRecognizer, ensureGigaamModels } from '../stt/gigaam.js';
import type { ServeOptions, TranscriptionRequestLog } from '../types.js';
import { DEFAULT_THREADS } from './quickText.js';

/** `brfly serve` — an existing path named `serve` keeps the batch mode, like `brfly t` */
export function isServeCommand(args: string[]): boolean {
  return args[0] === SERVE_COMMAND && !existsSync(args[0]);
}

export function parseServeArgs(
  args: string[],
  env: Record<string, string | undefined> = process.env,
): ServeOptions {
  const argv = yargs(args.slice(1))
    .scriptName('brfly serve')
    .usage(
      '$0 [options]\n\nOpenAI-compatible speech-to-text server: POST /v1/audio/transcriptions (e.g. behind LiteLLM)',
    )
    .option('host', {
      type: 'string',
      description: 'Interface to listen on (env BRFLY_HOST); 0.0.0.0 for every interface',
      default: DEFAULT_SERVE_HOST,
    })
    .option('port', {
      alias: 'p',
      type: 'number',
      description: 'Port (env BRFLY_PORT)',
      default: DEFAULT_SERVE_PORT,
    })
    .option('model', {
      alias: 'm',
      type: 'string',
      description: 'GigaAM model, pulled on first use (see: brfly list -a)',
      default: DEFAULT_SPEECH_MODEL,
    })
    .option('threads', {
      alias: 't',
      type: 'number',
      description: 'CPU threads for recognition',
      default: DEFAULT_THREADS,
    })
    .option('models-dir', {
      type: 'string',
      description: 'Where models are stored (env BRFLY_MODELS_DIR)',
      default: SPEECH_MODELS_DIR,
    })
    .option('api-key', {
      type: 'string',
      description: 'Require "Authorization: Bearer <key>" (env BRFLY_API_KEY)',
    })
    .option('max-mb', {
      type: 'number',
      description: 'Largest accepted upload, MB',
      default: DEFAULT_SERVE_MAX_MB,
    })
    .help()
    .alias('help', 'h')
    .version(false)
    .strict()
    .parseSync();

  return {
    host: argv.host,
    port: argv.port,
    model: argv.model,
    threads: argv.threads,
    modelsDir: argv.modelsDir,
    apiKey: argv.apiKey || env.BRFLY_API_KEY || undefined,
    maxMb: argv.maxMb,
  };
}

/** One line per request on stderr: status, endpoint, file, audio length, time */
export function formatRequestLog(entry: TranscriptionRequestLog): string {
  const parts = [`${entry.status} ${entry.method} ${entry.path}`];
  if (entry.file !== undefined) {
    parts.push(`${entry.file} (${Math.round((entry.bytes ?? 0) / 1024)} KB)`);
  }
  if (entry.audioSeconds !== undefined) parts.push(`${entry.audioSeconds.toFixed(1)}s audio`);
  parts.push(`${entry.ms}ms`);
  if (entry.error) parts.push(entry.error);
  return `brfly: ${parts.join(' · ')}\n`;
}

export async function runServe(opts: ServeOptions): Promise<void> {
  const entry = resolveModelName(opts.model);
  if (entry.engine !== 'gigaam') {
    throw new Error(`brfly serve runs GigaAM models only, got ${entry.name}`);
  }
  const paths = await ensureGigaamModels(opts.modelsDir, entry);
  const recognizer = await createGigaamRecognizer(paths, opts.threads);

  const server = await startTranscriptionServer({
    host: opts.host,
    port: opts.port,
    model: entry.name,
    apiKey: opts.apiKey,
    maxBytes: opts.maxMb * 1024 * 1024,
    transcribe: (file) => recognizer.transcribe(file),
    onRequest: (request) => process.stderr.write(formatRequestLog(request)),
  });
  process.stderr.write(
    `brfly: serving ${entry.name} at ${server.url}/v1/audio/transcriptions${opts.apiKey ? ' (API key required)' : ''}\n`,
  );

  const stop = () => {
    server.close().then(() => process.exit(0));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

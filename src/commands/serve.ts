import { existsSync } from 'node:fs';
import yargs from 'yargs';
import {
  APP_VERSION,
  DEFAULT_SERVE_HOST,
  DEFAULT_SERVE_MAX_MB,
  DEFAULT_SERVE_PORT,
  SERVE_COMMAND,
  SPEECH_MODELS_DIR,
} from '../config.js';
import { logFiles, runLogs } from '../daemon/logs.js';
import { probePort } from '../daemon/ops.js';
import { DEFAULT_SPEECH_MODEL } from '../models/registry.js';
import { printBanner } from '../server/banner.js';
import { installProcessGuards } from '../server/guards.js';
import {
  dim,
  formatRequestLine,
  isInteractive,
  logEvent,
  logRequest,
  print,
  startRequestBox,
  stripAnsi,
  yellow,
} from '../server/logger.js';
import { createServiceFromSetup, parseModelList } from '../server/runtime.js';
import { startTranscriptionServer } from '../server/transcriptionServer.js';
import { loadUserConfig } from '../settings/load.js';
import type { ServeOptions, TranscriptionRequestLog } from '../types.js';
import { analysisArgOptions, pickAnalysisArgs } from './analysisArgs.js';
import { PRECISE_ARG_OPTIONS, pickPreciseArgs } from './preciseArgs.js';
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
      '$0 [options]\n\nSpeech-to-text server: OpenAI /v1/audio/transcriptions (LiteLLM), MCP at /mcp, /health, /metrics.\nIn the background on macOS: brfly daemon',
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
      description:
        'Default model: a request that names none gets it (env BRFLY_MODEL; see: brfly list -a)',
      default: env.BRFLY_MODEL || DEFAULT_SPEECH_MODEL,
    })
    .option('models', {
      type: 'string',
      description:
        'More models to serve, chosen by the request\'s "model", each loaded on first use: gigaam,parakeet,whisper:turbo (env BRFLY_MODELS)',
      default: env.BRFLY_MODELS || '',
    })
    .option('pull', {
      type: 'boolean',
      description:
        'Pull a missing model on its first request; --no-pull serves installed models only (env BRFLY_PULL=0)',
      default: !['0', 'false', 'no', 'off'].includes((env.BRFLY_PULL ?? '').toLowerCase()),
    })
    .option('threads', {
      alias: 't',
      type: 'number',
      description: 'CPU threads for recognition (env BRFLY_THREADS)',
      default: Number(env.BRFLY_THREADS) || DEFAULT_THREADS,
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
      description: 'Largest accepted upload, MB (env BRFLY_MAX_MB)',
      default: DEFAULT_SERVE_MAX_MB,
    })
    .options(PRECISE_ARG_OPTIONS)
    .options(
      analysisArgOptions({
        speakers: env.BRFLY_SPEAKERS || 'off',
        events: env.BRFLY_EVENTS === '1' || env.BRFLY_EVENTS === 'true',
      }),
    )
    .help()
    .alias('help', 'h')
    .version(false)
    .strict()
    .parseSync();

  return {
    host: argv.host,
    port: argv.port,
    model: argv.model,
    models: parseModelList(argv.models),
    pull: argv.pull,
    threads: argv.threads,
    modelsDir: argv.modelsDir,
    apiKey: argv.apiKey || env.BRFLY_API_KEY || undefined,
    maxMb: argv.maxMb,
    ...pickPreciseArgs(argv),
    ...pickAnalysisArgs(argv),
  };
}

/** A request line as the log shows it (no colour when stderr is not a terminal) */
export function formatRequestLog(entry: TranscriptionRequestLog): string {
  return stripAnsi(formatRequestLine(entry));
}

/** The address a client on this machine uses for the server */
export function localUrl(host: string, port: number): string {
  const local = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  return `http://${local.includes(':') ? `[${local}]` : local}:${port}`;
}

/**
 * A second `brfly serve` on a port its twin already holds: say who serves it and, at a
 * terminal, follow that instance's log. Exit 0 — under launchd that is not a crash to restart.
 */
async function attachToRunning(url: string, apiKey: string | undefined): Promise<void> {
  const info = (await fetch(`${url}/health`, {
    headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
    signal: AbortSignal.timeout(2000),
  })
    .then((response) => response.json())
    .catch(() => ({}))) as { pid?: number; logs?: string[]; version?: string };
  print(
    `brfly: already running at ${url}${info.pid ? ` (pid ${info.pid}${info.version ? `, v${info.version}` : ''})` : ''} — this process serves nothing`,
  );
  const files = (info.logs ?? []).filter((file) => existsSync(file));
  if (!files.length || !process.stdout.isTTY) return;
  print(dim(`brfly: following ${files.join(', ')} — Ctrl+C detaches, the server keeps running`));
  await runLogs({ follow: true, lines: 20, files });
}

export async function runServe(opts: ServeOptions): Promise<void> {
  installProcessGuards();
  const url = localUrl(opts.host, opts.port);
  if ((await probePort(opts.port, new URL(url).hostname)) === 'brfly') {
    await attachToRunning(url, opts.apiKey);
    process.exit(0);
  }

  const config = loadUserConfig();
  if (!isInteractive)
    logEvent(
      'loading',
      [opts.model, ...(opts.models ?? [])].join(', '),
      `${opts.threads} threads`,
      `pid ${process.pid}`,
    );
  const service = await createServiceFromSetup(opts);
  const daemon = process.env.BRFLY_DAEMON === '1';
  const server = await startTranscriptionServer({
    host: opts.host,
    port: opts.port,
    service,
    apiKey: opts.apiKey,
    maxBytes: opts.maxMb * 1024 * 1024,
    modelsDir: opts.modelsDir,
    analysis: { speakers: opts.speakers, events: opts.events },
    logFiles: daemon ? logFiles() : undefined,
    onRequest: logRequest,
  });
  const exposed = !['127.0.0.1', 'localhost', '::1'].includes(opts.host);

  if (isInteractive) {
    printBanner({
      url,
      models: service.models,
      threads: opts.threads,
      apiKey: opts.apiKey,
      exposed,
      configFile: config.loaded ? config.path : undefined,
    });
    startRequestBox();
  } else {
    // A log file gets one line per event, never the banner: it would carry the key
    logEvent(
      'started',
      `v${APP_VERSION}`,
      `pid ${process.pid}`,
      server.url,
      service.models.join(', '),
      `${opts.threads} threads`,
      `max ${opts.maxMb} MB`,
      opts.apiKey ? 'key on' : yellow(exposed ? 'key OFF, exposed' : 'key off'),
      config.loaded ? `config ${config.path}` : '',
    );
  }

  // launchd and Kubernetes stop with SIGTERM. Say so, and exit non-zero: KeepAlive treats a
  // kill as a crash to recover from
  for (const [signal, code] of [
    ['SIGTERM', 143],
    ['SIGINT', 130],
  ] as const) {
    process.once(signal, () => {
      logEvent('stopped', signal);
      server.close().finally(() => process.exit(code));
      setTimeout(() => process.exit(code), 3000).unref();
    });
  }
}

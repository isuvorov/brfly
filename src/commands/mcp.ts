import { existsSync } from 'node:fs';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import yargs from 'yargs';
import { DEFAULT_SERVE_MAX_MB, MCP_COMMAND, SPEECH_MODELS_DIR } from '../config.js';
import { DEFAULT_SPEECH_MODEL } from '../models/registry.js';
import { installProcessGuards } from '../server/guards.js';
import { createMcpServer } from '../server/mcpServer.js';
import { createServiceFromSetup, parseModelList } from '../server/runtime.js';
import type { PreciseOptions } from '../types.js';
import { PRECISE_ARG_OPTIONS, pickPreciseArgs } from './preciseArgs.js';
import { DEFAULT_THREADS } from './quickText.js';

export interface McpOptions extends PreciseOptions {
  model: string;
  models: string[];
  threads: number;
  modelsDir: string;
  maxMb: number;
}

/** `brfly mcp` — an existing path named `mcp` keeps the batch mode, like `brfly t` */
export function isMcpCommand(args: string[]): boolean {
  return args[0] === MCP_COMMAND && !existsSync(args[0]);
}

export function parseMcpArgs(
  args: string[],
  env: Record<string, string | undefined> = process.env,
): McpOptions {
  const argv = yargs(args.slice(1))
    .scriptName('brfly mcp')
    .usage(
      '$0 [options]\n\nMCP server over stdio: the transcribe, list_models and status tools.\nThe model loads on the first transcribe call. Over HTTP the same tools are at /mcp of "brfly serve".',
    )
    .option('model', {
      alias: 'm',
      type: 'string',
      description: 'Default model (env BRFLY_MODEL)',
      default: env.BRFLY_MODEL || DEFAULT_SPEECH_MODEL,
    })
    .option('models', {
      type: 'string',
      description:
        'More models the transcribe tool may use: gigaam,parakeet,whisper (env BRFLY_MODELS)',
      default: env.BRFLY_MODELS || '',
    })
    .option('threads', {
      alias: 't',
      type: 'number',
      description: 'CPU threads (env BRFLY_THREADS)',
      default: Number(env.BRFLY_THREADS) || DEFAULT_THREADS,
    })
    .option('models-dir', {
      type: 'string',
      description: 'Where models are stored (env BRFLY_MODELS_DIR)',
      default: SPEECH_MODELS_DIR,
    })
    .option('max-mb', {
      type: 'number',
      description: 'Largest file a "url" may download, MB',
      default: DEFAULT_SERVE_MAX_MB,
    })
    .options(PRECISE_ARG_OPTIONS)
    .help()
    .alias('help', 'h')
    .version(false)
    .strict()
    .parseSync();
  return {
    model: argv.model,
    models: parseModelList(argv.models),
    threads: argv.threads,
    modelsDir: argv.modelsDir,
    maxMb: argv.maxMb,
    ...pickPreciseArgs(argv),
  };
}

/** stdout belongs to the protocol: everything else goes to stderr */
export async function runMcp(opts: McpOptions): Promise<void> {
  installProcessGuards();
  const service = await createServiceFromSetup({ ...opts, lazy: true });
  const server = createMcpServer({
    service,
    modelsDir: opts.modelsDir,
    maxBytes: opts.maxMb * 1024 * 1024,
  });
  await server.connect(new StdioServerTransport());
}

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import yargs from 'yargs';
import { SPEECH_MODELS_DIR } from '../config.js';
import {
  formatAge,
  formatSize,
  listInstalledModels,
  pullModel,
  removeModel,
} from '../models/modelStore.js';
import { MODEL_CATALOG, resolveModelName } from '../models/registry.js';
import type { InstalledModel, ModelEntry } from '../types.js';

/** ollama-style model management: `brfly pull`, `brfly list`, `brfly rm` */
export const MODEL_COMMANDS = ['pull', 'list', 'ls', 'rm'] as const;

/** An existing path with the same name keeps the batch mode, like `brfly t` */
export function isModelCommand(args: string[]): boolean {
  const first = args[0];
  return (MODEL_COMMANDS as readonly string[]).includes(first) && !existsSync(first);
}

/** Aligns columns with two spaces between them, like `ollama list` */
export function formatTable(rows: string[][]): string {
  const widths = rows[0].map((_, col) => Math.max(...rows.map((row) => row[col].length)));
  return rows
    .map((row) =>
      row
        .map((cell, col) => (col === row.length - 1 ? cell : cell.padEnd(widths[col] + 3)))
        .join('')
        .trimEnd(),
    )
    .join('\n');
}

function shortenHome(path: string): string {
  const home = homedir();
  return path.startsWith(home) ? `~${path.slice(home.length)}` : path;
}

export function formatInstalledTable(models: InstalledModel[], now: Date = new Date()): string {
  const withSource = models.some((m) => m.external);
  const header = ['NAME', 'SIZE', 'MODIFIED', ...(withSource ? ['SOURCE'] : [])];
  const rows = models.map((m) => [
    m.entry.name,
    formatSize(m.sizeBytes),
    formatAge(m.modifiedAt, now),
    ...(withSource ? [m.external ? shortenHome(m.location) : ''] : []),
  ]);
  return formatTable([header, ...rows]);
}

export function formatCatalogTable(catalog: readonly ModelEntry[], installed: Set<string>): string {
  const rows = catalog.map((m) => [
    m.name,
    formatSize(m.sizeBytes),
    installed.has(m.name) ? 'yes' : '',
    m.description,
  ]);
  return formatTable([['NAME', 'SIZE', 'INSTALLED', 'DESCRIPTION'], ...rows]);
}

const modelsDirOption = {
  type: 'string',
  description: 'Where models are stored (env BRFLY_MODELS_DIR)',
  default: SPEECH_MODELS_DIR,
} as const;

export async function runModelCommand(args: string[]): Promise<void> {
  const out = (s: string) => process.stdout.write(`${s}\n`);
  const err = (s: string) => process.stderr.write(`${s}\n`);

  await yargs(args)
    .scriptName('brfly')
    .command(
      'pull <models...>',
      'Download models (e.g. gigaam, gigaam:v3, whisper:small)',
      (y) =>
        y
          .positional('models', { type: 'string', array: true, demandOption: true })
          .option('models-dir', modelsDirOption),
      async (argv) => {
        // Resolve every name first, so a typo fails before any download
        const entries = argv.models.map((name) => resolveModelName(name));
        for (const entry of entries) {
          const status = await pullModel(entry, argv.modelsDir);
          err(
            status === 'exists'
              ? `brfly: ${entry.name} is up to date`
              : `brfly: pulled ${entry.name}`,
          );
        }
      },
    )
    .command(
      ['list', 'ls'],
      'List installed models',
      (y) =>
        y
          .option('available', {
            alias: 'a',
            type: 'boolean',
            default: false,
            description: 'Show every model that can be pulled',
          })
          .option('models-dir', modelsDirOption),
      async (argv) => {
        const installed = await listInstalledModels(argv.modelsDir);
        if (argv.available) {
          out(formatCatalogTable(MODEL_CATALOG, new Set(installed.map((m) => m.entry.name))));
          return;
        }
        out(formatInstalledTable(installed));
        if (installed.length === 0)
          err('brfly: no models yet, try: brfly pull gigaam (or brfly list -a)');
      },
    )
    .command(
      'rm <models...>',
      'Remove models',
      (y) =>
        y
          .positional('models', { type: 'string', array: true, demandOption: true })
          .option('models-dir', modelsDirOption),
      async (argv) => {
        const entries = argv.models.map((name) => resolveModelName(name));
        for (const entry of entries) {
          if (!(await removeModel(entry, argv.modelsDir))) {
            throw new Error(`${entry.name} is not installed in ${argv.modelsDir}`);
          }
          err(`brfly: deleted ${entry.name}`);
        }
      },
    )
    .demandCommand(1)
    .strict()
    .help()
    .alias('help', 'h')
    .version(false)
    .fail((message, error) => {
      throw error ?? new Error(message);
    })
    .parseAsync();
}

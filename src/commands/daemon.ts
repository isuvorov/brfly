import { existsSync } from 'node:fs';
import yargs from 'yargs';
import { APP_NAME, DAEMON_COMMAND, LOGS_COMMAND } from '../config.js';
import { type LogStream, runLogs } from '../daemon/logs.js';
import * as ops from '../daemon/ops.js';
import { bold, cyan, dim, green, red, yellow } from '../server/logger.js';

/** `brfly daemon …` and `brfly logs` — an existing path with that name keeps the batch mode */
export function isDaemonCommand(args: string[]): boolean {
  return (args[0] === DAEMON_COMMAND || args[0] === LOGS_COMMAND) && !existsSync(args[0]);
}

const ACTIONS = [
  'up',
  'install',
  'uninstall',
  'start',
  'stop',
  'restart',
  'status',
  'logs',
] as const;
type Action = (typeof ACTIONS)[number];

export interface DaemonArgs {
  action: Action;
  port?: number;
  host?: string;
  apiKey?: string;
  noKey: boolean;
  launcher: boolean;
  color: boolean;
  json: boolean;
  purge: boolean;
  follow: boolean;
  lines: number;
  stream: LogStream;
  clear: boolean;
  showKey: boolean;
}

export function parseDaemonArgs(args: string[]): DaemonArgs {
  // `brfly logs …` is `brfly daemon logs …`
  const rest = args[0] === LOGS_COMMAND ? ['logs', ...args.slice(1)] : args.slice(1);
  const argv = yargs(rest)
    .scriptName(`${APP_NAME} daemon`)
    .usage(
      `$0 [action] [options]

brfly serve in the background under launchd (macOS): starts at login, restarts on a crash,
logs to ~/.local/share/brfly/logs. Without an action: install or start whatever is needed,
then follow the log.

Actions: ${ACTIONS.join(', ')}`,
    )
    .option('port', { alias: 'p', type: 'number', description: 'Port to serve on (install/up)' })
    .option('host', {
      type: 'string',
      description: 'Interface (install/up); 0.0.0.0 to reach it from other machines',
    })
    .option('api-key', { type: 'string', description: 'Pin this key (default: keep or generate)' })
    .option('key', {
      type: 'boolean',
      default: true,
      description: 'Require a key; --no-key runs without one (localhost only)',
    })
    .option('launcher', {
      type: 'boolean',
      default: true,
      description: 'Run through brfly.app so Login Items shows brfly, not "node" (--no-launcher)',
    })
    .option('color', {
      type: 'boolean',
      default: true,
      description: 'Keep colours in the log files',
    })
    .option('json', { type: 'boolean', default: false, description: 'Machine-readable report' })
    .option('purge', {
      type: 'boolean',
      default: false,
      description: 'uninstall: delete the logs too',
    })
    .option('show-key', { type: 'boolean', default: false, description: 'status: print the key' })
    .option('follow', { alias: 'f', type: 'boolean', description: 'logs: keep reading' })
    .option('lines', {
      alias: 'n',
      type: 'number',
      default: 50,
      description: 'logs: lines to show',
    })
    .option('err', { type: 'boolean', default: false, description: 'logs: stderr only' })
    .option('out', { type: 'boolean', default: false, description: 'logs: stdout only' })
    .option('clear', { type: 'boolean', default: false, description: 'logs: empty the files' })
    .help()
    .alias('help', 'h')
    .version(false)
    .strictOptions()
    .fail((message, error) => {
      throw error ?? new Error(message);
    })
    .parseSync();
  const action = String(argv._[0] ?? 'up') as Action;
  if (!ACTIONS.includes(action)) {
    throw new Error(`Unknown daemon action "${action}". Known: ${ACTIONS.join(', ')}`);
  }
  return {
    action,
    port: argv.port,
    host: argv.host,
    apiKey: argv.apiKey,
    noKey: !argv.key,
    launcher: argv.launcher,
    color: argv.color,
    json: argv.json,
    purge: argv.purge,
    // Without an action, `up` follows the log at a terminal; `logs` follows only when asked
    follow: argv.follow ?? (action === 'up' && argv._.length === 0),
    lines: argv.lines,
    stream: argv.err ? 'err' : argv.out ? 'out' : 'all',
    clear: argv.clear,
    showKey: argv.showKey,
  };
}

export function formatReport(report: ops.DaemonReport, showKey = false): string {
  const yes = (value: boolean, word: string) => (value ? green(word) : red(`not ${word}`));
  const lines = [
    `  ${bold(APP_NAME)} daemon ${dim('·')} ${report.did}`,
    `  ${dim('launchd')}   ${yes(report.installed, 'installed')}, ${yes(report.loaded, 'loaded')}, ${
      report.running ? green(`running (pid ${report.pid})`) : red('not running')
    }${report.lastExitCode ? yellow(` · last exit ${report.lastExitCode}`) : ''}`,
    `  ${dim('server')}    ${report.healthy ? green('answers') : red('does not answer')} ${cyan(report.url)}`,
    `  ${dim('logs')}      ${report.logs.out}`,
    `            ${report.logs.err}`,
    `  ${dim('plist')}     ${report.plist}`,
  ];
  if (report.apiKey && showKey) lines.push(`  ${dim('API key')}   ${yellow(report.apiKey)}`);
  for (const warning of report.warnings) lines.push(`  ${yellow('⚠')} ${warning}`);
  return `${lines.join('\n')}\n`;
}

export async function runDaemonCommand(args: string[]): Promise<number> {
  const opts = parseDaemonArgs(args);
  if (opts.action === 'logs') {
    return runLogs({
      follow: opts.follow,
      lines: opts.lines,
      stream: opts.stream,
      clear: opts.clear,
    });
  }
  const install = {
    port: opts.port,
    host: opts.host,
    apiKey: opts.apiKey,
    noKey: opts.noKey,
    launcher: opts.launcher,
    color: opts.color,
  };
  const report = await {
    up: () => ops.up(install),
    install: () => ops.install(install),
    uninstall: () => ops.uninstall(opts.purge),
    start: ops.start,
    stop: ops.stop,
    restart: ops.restart,
    status: ops.status,
  }[opts.action]();

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return report.ok ? 0 : 1;
  }
  if (opts.showKey && !report.apiKey) {
    report.apiKey = ops.plannedPlist().apiKey;
  }
  // A freshly pinned key is shown once, at the terminal that installed it
  process.stderr.write(formatReport(report, opts.showKey || report.action !== 'status'));
  if (opts.follow && process.stdout.isTTY && report.ok) {
    process.stderr.write(
      dim(`\n  following the log — Ctrl+C detaches, the daemon keeps running\n\n`),
    );
    return runLogs({ follow: true, lines: 20 });
  }
  return report.ok ? 0 : 1;
}

import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import { APP_NAME, DEFAULT_SERVE_HOST, DEFAULT_SERVE_PORT } from '../config.js';
import { loadUserConfig } from '../settings/load.js';
import {
  bootoutService,
  bootstrapService,
  kickstartService,
  printService,
  type ServiceState,
} from './launchctl.js';
import {
  ensureLauncher,
  findAppIcon,
  findSigningIdentity,
  launcherBundleId,
  launcherPaths,
} from './launcher.js';
import { daemonPaths } from './paths.js';
import { buildPlist, collectEnvironment, programArguments, readPlistEnv } from './plist.js';

/** launchd never rotates anything */
const LOG_ROTATE_BYTES = 10 * 1024 * 1024;
/** A first start may pull the model (~200 MB) before the port opens */
const HEALTH_TIMEOUT_MS = 60_000;
const POLL_MS = 250;

export type DaemonAction = 'install' | 'uninstall' | 'start' | 'stop' | 'restart' | 'status' | 'up';

export interface DaemonReport {
  action: DaemonAction;
  /** What `up` decided, or what the action did */
  did: string;
  ok: boolean;
  installed: boolean;
  loaded: boolean;
  running: boolean;
  /** Answered /health as brfly */
  healthy: boolean;
  pid?: number;
  lastExitCode?: number;
  url: string;
  plist: string;
  logs: { out: string; err: string };
  /** Printed by install only: a daemon has no terminal of its own to show it on */
  apiKey?: string;
  warnings: string[];
}

export interface InstallOptions {
  port?: number;
  host?: string;
  apiKey?: string;
  /** Explicitly no key: localhost-only use */
  noKey?: boolean;
  color?: boolean;
  /** Run through the brfly.app launcher (default), so Login Items shows brfly, not "node" */
  launcher?: boolean;
}

export function assertDarwin(): void {
  if (process.platform !== 'darwin') {
    throw new Error(
      `brfly daemon uses launchd (macOS). On Linux run "brfly serve" under systemd or in a container (current: ${process.platform})`,
    );
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Who answers on the port: brfly, something else, or nobody */
export async function probePort(
  port: number,
  host = '127.0.0.1',
): Promise<'brfly' | 'other' | 'free'> {
  try {
    const response = await fetch(`http://${host}:${port}/health`, {
      signal: AbortSignal.timeout(1500),
    });
    const body = (await response.json().catch(() => null)) as { app?: string } | null;
    return body?.app === APP_NAME ? 'brfly' : 'other';
  } catch {
    return 'free';
  }
}

async function waitForHealth(port: number, timeoutMs = HEALTH_TIMEOUT_MS): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await probePort(port)) === 'brfly') return true;
    await sleep(POLL_MS);
  }
  return false;
}

/** `bootout` returns before launchd is done; a bootstrap inside that window fails */
async function waitUntilUnloaded(timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && (await printService()).loaded) await sleep(POLL_MS);
}

function rotateIfLarge(file: string) {
  try {
    if (statSync(file).size >= LOG_ROTATE_BYTES) renameSync(file, `${file}.1`);
  } catch {}
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf-8');
  } catch {
    return undefined;
  }
}

function safeRealpath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** The port the installed daemon listens on */
function installedPort(plist: string | undefined): number {
  return Number(plist && readPlistEnv(plist, 'BRFLY_PORT')) || DEFAULT_SERVE_PORT;
}

/** What install would write right now, and the key it pins */
export function plannedPlist(options: InstallOptions = {}): { plist: string; apiKey?: string } {
  const paths = daemonPaths();
  const installed = readText(paths.plist);
  const applied = loadUserConfig();
  // The key survives reinstalls: LiteLLM holds a copy of it
  const fromConfig = applied.keys.includes('BRFLY_API_KEY');
  // Installed with --no-key and nothing asks for a key now: stay keyless
  const keyless =
    options.noKey ||
    (installed !== undefined &&
      !readPlistEnv(installed, 'BRFLY_API_KEY') &&
      !options.apiKey &&
      !process.env.BRFLY_API_KEY);
  const apiKey = keyless
    ? undefined
    : options.apiKey ||
      (fromConfig ? undefined : process.env.BRFLY_API_KEY) ||
      (installed && readPlistEnv(installed, 'BRFLY_API_KEY')) ||
      (fromConfig ? undefined : randomBytes(24).toString('base64url'));
  const env = { ...process.env };
  if (keyless) delete env.BRFLY_API_KEY;
  const environment = collectEnvironment({
    execPath: stableExecPath(process.execPath),
    home: homedir(),
    env,
    fromConfigFile: applied.keys,
    port: options.port ?? (installed ? installedPort(installed) : undefined),
    host: options.host,
    apiKey,
    color: options.color ?? true,
  });
  const launcher = options.launcher === false ? undefined : launcherPaths().executable;
  const plist = buildPlist({
    label: paths.label,
    programArguments: programArguments(
      stableExecPath(process.execPath),
      safeRealpath(process.argv[1] ?? ''),
      launcher,
    ),
    associatedBundleId: launcher ? launcherBundleId : undefined,
    environment,
    workingDirectory: homedir(),
    outLog: paths.outLog,
    errLog: paths.errLog,
  });
  return { plist, apiKey: apiKey || (fromConfig ? process.env.BRFLY_API_KEY : undefined) };
}

/**
 * `brew upgrade` deletes /opt/homebrew/Cellar/node/<ver>/bin/node; the stable symlink survives.
 */
export function stableExecPath(execPath: string): string {
  const match = /^(\/opt\/homebrew|\/usr\/local)\/Cellar\/[^/]+\/[^/]+\/bin\/([^/]+)$/.exec(
    execPath,
  );
  if (!match) return execPath;
  const stable = `${match[1]}/bin/${match[2]}`;
  return existsSync(stable) && safeRealpath(stable) === safeRealpath(execPath) ? stable : execPath;
}

async function report(
  action: DaemonAction,
  did: string,
  extra: Partial<DaemonReport> = {},
): Promise<DaemonReport> {
  const paths = daemonPaths();
  const plist = readText(paths.plist);
  const port = installedPort(plist);
  const state: ServiceState = await printService();
  const healthy = (await probePort(port)) === 'brfly';
  const host = (plist && readPlistEnv(plist, 'BRFLY_HOST')) || DEFAULT_SERVE_HOST;
  return {
    action,
    did,
    ok: true,
    installed: Boolean(plist),
    loaded: state.loaded,
    running: state.running,
    healthy,
    pid: state.pid,
    lastExitCode: state.lastExitCode,
    url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`,
    plist: paths.plist,
    logs: { out: paths.outLog, err: paths.errLog },
    warnings: [],
    ...extra,
  };
}

async function load(plistPath: string): Promise<void> {
  const result = await bootstrapService(plistPath);
  if (result.code !== 0) {
    throw new Error(`launchctl bootstrap failed: ${result.stderr.trim() || result.code}`);
  }
  // Run now, not after ThrottleInterval; a no-op when RunAtLoad already started it
  await kickstartService(false);
}

export async function install(options: InstallOptions = {}): Promise<DaemonReport> {
  assertDarwin();
  const paths = daemonPaths();
  const warnings: string[] = [];
  let useLauncher = options.launcher !== false;
  if (useLauncher) {
    const built = await ensureLauncher(launcherPaths(), findAppIcon(), await findSigningIdentity());
    if (built.warning) warnings.push(built.warning);
    if (built.error) {
      // Without the launcher the daemon still works, it just shows up as "node"
      warnings.push(`${built.error}; running without the brfly.app launcher`);
      useLauncher = false;
    }
  }
  const { plist, apiKey } = plannedPlist({ ...options, launcher: useLauncher });
  const port = installedPort(plist);
  const previous = readText(paths.plist);
  const loaded = (await printService()).loaded;

  // A brfly started by hand on the same port would make the daemon exit at once
  if (!loaded && (await probePort(port)) !== 'free') {
    throw new Error(
      `Port ${port} is taken (a "brfly serve" in a terminal?) — stop it or pass --port`,
    );
  }

  mkdirSync(paths.logDir, { recursive: true });
  mkdirSync(dirname(paths.plist), { recursive: true });
  rotateIfLarge(paths.outLog);
  rotateIfLarge(paths.errLog);
  // The plist holds the key
  writeFileSync(paths.plist, plist, { mode: 0o600 });
  chmodSync(paths.plist, 0o600);

  let did = 'installed';
  if (previous === plist && loaded) {
    did = 'unchanged';
  } else {
    if (loaded) {
      await bootoutService();
      await waitUntilUnloaded();
      did = previous ? 'reinstalled' : 'installed';
    }
    await load(paths.plist);
  }
  const healthy = await waitForHealth(port);
  const result = await report('install', did, { apiKey });
  result.warnings.push(...warnings);
  if (!healthy) {
    result.ok = false;
    result.warnings.push(
      `No answer on /health within ${HEALTH_TIMEOUT_MS / 1000}s — see "${APP_NAME} daemon logs --err"`,
    );
  }
  return result;
}

export async function uninstall(purge = false): Promise<DaemonReport> {
  assertDarwin();
  const paths = daemonPaths();
  await bootoutService();
  rmSync(paths.plist, { force: true });
  if (purge) {
    for (const file of [paths.outLog, paths.errLog]) rmSync(file, { force: true });
  }
  return report('uninstall', purge ? 'removed with logs' : 'removed (logs kept)');
}

export async function start(): Promise<DaemonReport> {
  assertDarwin();
  const paths = daemonPaths();
  if (!existsSync(paths.plist)) throw new Error(`Not installed — run "${APP_NAME} daemon install"`);
  await load(paths.plist);
  await waitForHealth(installedPort(readText(paths.plist)));
  return report('start', 'started');
}

/** Unloads the job: KeepAlive would restart a plain kill. The plist stays for `start` */
export async function stop(): Promise<DaemonReport> {
  assertDarwin();
  await bootoutService();
  await waitUntilUnloaded();
  return report('stop', 'stopped');
}

export async function restart(): Promise<DaemonReport> {
  assertDarwin();
  const paths = daemonPaths();
  if (!existsSync(paths.plist)) throw new Error(`Not installed — run "${APP_NAME} daemon install"`);
  if (!(await printService()).loaded) await load(paths.plist);
  else await kickstartService(true);
  await sleep(500);
  await waitForHealth(installedPort(readText(paths.plist)));
  return report('restart', 'restarted');
}

export async function status(): Promise<DaemonReport> {
  assertDarwin();
  const result = await report('status', 'checked');
  result.ok = result.healthy;
  return result;
}

/**
 * PATH is the shell's and differs between terminals; a reinstall (and a restart that drops the
 * jobs in flight) only for that would be pointless. Everything else counts
 */
export function withoutPath(plist: string): string {
  return plist.replace(/<key>PATH<\/key>\s*<string>[^<]*<\/string>/, '');
}

export type UpPlan = 'install' | 'reinstall' | 'nothing' | 'restart' | 'start';

/**
 * `brfly daemon` with no subcommand: whatever gets it running with the current settings.
 * A healthy daemon with an up-to-date plist is left alone.
 */
export function planUp(input: {
  installed: boolean;
  /** The installed plist differs from what install would write now (new brfly, new flags) */
  stale: boolean;
  loaded: boolean;
  healthy: boolean;
}): UpPlan {
  if (!input.installed) return 'install';
  if (input.stale) return 'reinstall';
  if (input.healthy) return 'nothing';
  if (input.loaded) return 'restart';
  return 'start';
}

export async function up(options: InstallOptions = {}): Promise<DaemonReport> {
  assertDarwin();
  const paths = daemonPaths();
  const installed = readText(paths.plist);
  const state = await printService();
  const plan = planUp({
    installed: Boolean(installed),
    stale:
      Boolean(installed) &&
      withoutPath(installed ?? '') !== withoutPath(plannedPlist(options).plist),
    loaded: state.loaded,
    healthy: (await probePort(installedPort(installed))) === 'brfly',
  });
  if (plan === 'install' || plan === 'reinstall')
    return { ...(await install(options)), action: 'up' };
  if (plan === 'restart') return { ...(await restart()), action: 'up' };
  if (plan === 'start') return { ...(await start()), action: 'up' };
  return report('up', 'already running');
}

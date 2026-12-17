import { spawn } from 'node:child_process';
import { serviceId, serviceTarget } from './paths.js';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Never rejects: a missing binary is `code: -1`, so callers stay branch-free */
export function run(cmd: string, args: string[]): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', (err: Error) => resolve({ code: -1, stdout, stderr: err.message }));
    child.on('close', (code: number | null) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

export interface ServiceState {
  loaded: boolean;
  running: boolean;
  pid?: number;
  lastExitCode?: number;
}

/** `launchctl print` is the only source of truth; exit 113 is the normal "not loaded" */
export function parseLaunchctlPrint(result: RunResult): ServiceState {
  if (result.code !== 0) return { loaded: false, running: false };
  const state: ServiceState = {
    loaded: true,
    running: /^\s*state\s*=\s*running/m.test(result.stdout),
  };
  const pid = /^\s*pid\s*=\s*(\d+)/m.exec(result.stdout);
  if (pid) state.pid = Number(pid[1]);
  const exit = /^\s*last exit code\s*=\s*(-?\d+)/m.exec(result.stdout);
  if (exit) state.lastExitCode = Number(exit[1]);
  return state;
}

export async function printService(): Promise<ServiceState> {
  return parseLaunchctlPrint(await run('launchctl', ['print', serviceId()]));
}

export async function bootstrapService(plist: string): Promise<RunResult> {
  const result = await run('launchctl', ['bootstrap', serviceTarget(), plist]);
  // Bootstrapping a job that is already loaded is a no-op, not a failure
  if (result.code === 0 || /already|Input\/output error/i.test(result.stderr)) {
    return { ...result, code: 0 };
  }
  return result;
}

export async function bootoutService(): Promise<RunResult> {
  const result = await run('launchctl', ['bootout', serviceId()]);
  if (result.code === 0 || /No such process|Could not find service/i.test(result.stderr)) {
    return { ...result, code: 0 };
  }
  return result;
}

/** `-k` kills the running instance first: the reliable "pick up new code"; without it, a no-op for a running job */
export function kickstartService(kill: boolean): Promise<RunResult> {
  return run('launchctl', ['kickstart', ...(kill ? ['-k'] : []), serviceId()]);
}

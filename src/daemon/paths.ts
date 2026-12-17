import { homedir } from 'node:os';
import { join } from 'node:path';
import { APP_NAME } from '../config.js';

/** launchd knows a job by its label forever — changing it orphans installed plists */
export const DAEMON_LABEL = `com.isuvorov.${APP_NAME}`;

export interface DaemonPaths {
  label: string;
  plist: string;
  logDir: string;
  outLog: string;
  errLog: string;
}

/**
 * `~/.local/share/brfly/logs`, next to the models — not `~/Library/Logs`: one predictable
 * place on every machine beats a macOS-only convention. BRFLY_LOG_DIR overrides it.
 */
export function logDir(
  home: string = homedir(),
  env: Record<string, string | undefined> = process.env,
): string {
  if (env.BRFLY_LOG_DIR) return env.BRFLY_LOG_DIR;
  return join(env.XDG_DATA_HOME || join(home, '.local', 'share'), APP_NAME, 'logs');
}

export function daemonPaths(
  home: string = homedir(),
  env: Record<string, string | undefined> = process.env,
): DaemonPaths {
  const dir = logDir(home, env);
  return {
    label: DAEMON_LABEL,
    plist: join(home, 'Library', 'LaunchAgents', `${DAEMON_LABEL}.plist`),
    logDir: dir,
    outLog: join(dir, 'server.log'),
    errLog: join(dir, 'server.error.log'),
  };
}

/** The logged-in user's GUI domain */
export function serviceTarget(uid: number = process.getuid?.() ?? 0): string {
  return `gui/${uid}`;
}

export function serviceId(uid?: number): string {
  return `${serviceTarget(uid)}/${DAEMON_LABEL}`;
}

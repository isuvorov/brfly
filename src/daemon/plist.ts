import { dirname } from 'node:path';

/**
 * launchd hands a job an almost empty environment: no PATH (so no ffmpeg), no shell profile,
 * none of the exported vars. Everything the server needs is baked into the plist.
 */
export const FORWARDED_ENV_KEYS = ['XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'NO_COLOR'] as const;
export const FORWARDED_ENV_PREFIX = 'BRFLY_';

const SYSTEM_PATH = [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin',
];

/** ffmpeg and whisper-cli are looked up in PATH; the runtime's own bin dir comes first */
export function buildPath(execPath: string, currentPath = ''): string {
  const seen = new Set<string>();
  return [dirname(execPath), ...currentPath.split(':'), ...SYSTEM_PATH]
    .filter((part) => part && !seen.has(part) && seen.add(part))
    .join(':');
}

export interface EnvironmentInput {
  execPath: string;
  home: string;
  env?: Record<string, string | undefined>;
  /** Names that came from config.json: left out, so editing the file + restart is enough */
  fromConfigFile?: readonly string[];
  port?: number;
  host?: string;
  /** Pinned key: a daemon has no terminal to print a generated one to */
  apiKey?: string;
  /** Keep ANSI in the log files — they are read back through `tail` */
  color?: boolean;
}

export function collectEnvironment(input: EnvironmentInput): Record<string, string> {
  const { env = process.env, fromConfigFile = [] } = input;
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (!value || fromConfigFile.includes(key)) continue;
    if (
      key.startsWith(FORWARDED_ENV_PREFIX) ||
      (FORWARDED_ENV_KEYS as readonly string[]).includes(key)
    ) {
      result[key] = value;
    }
  }
  if (input.port) result.BRFLY_PORT = String(input.port);
  if (input.host) result.BRFLY_HOST = input.host;
  if (input.apiKey) result.BRFLY_API_KEY = input.apiKey;
  if (input.color) {
    result.FORCE_COLOR = '1';
    delete result.NO_COLOR;
  }
  // Tells the server it runs under launchd: /health then reports the log files to attach to
  result.BRFLY_DAEMON = '1';
  result.HOME = input.home;
  result.PATH = buildPath(input.execPath, env.PATH ?? '');
  return result;
}

/**
 * `<runtime> <cli.js> serve`, never the bare bin: after `npm link` it is a symlink whose
 * shebang and exec bit launchd cannot be trusted with.
 */
export function programArguments(execPath: string, bin: string, launcher?: string): string[] {
  // The launcher goes first: it, not the runtime, is what macOS shows and asks about
  return [...(launcher ? [launcher] : []), execPath, bin, 'serve'];
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface PlistInput {
  label: string;
  programArguments: string[];
  environment: Record<string, string>;
  workingDirectory: string;
  outLog: string;
  errLog: string;
  /**
   * Bundle id of the launcher app. Without it Login Items draws the job as a generic "exec";
   * with it macOS attributes the job to brfly.app and shows its name and icon.
   */
  associatedBundleId?: string;
}

/**
 * KeepAlive.SuccessfulExit=false: a crash or a kill is restarted, an exit 0 is not — a second
 * `serve` on a port its twin holds exits 0 on purpose and must not loop.
 * ProcessType Interactive: recognition is CPU work the user waits for, not background housekeeping.
 */
export function buildPlist(input: PlistInput): string {
  const strings = (values: string[]) =>
    values.map((value) => `    <string>${escapeXml(value)}</string>`).join('\n');
  const env = Object.entries(input.environment)
    .map(
      ([key, value]) =>
        `    <key>${escapeXml(key)}</key>\n    <string>${escapeXml(value)}</string>`,
    )
    .join('\n');
  const associated = input.associatedBundleId
    ? `  <key>AssociatedBundleIdentifiers</key>
  <array>
    <string>${escapeXml(input.associatedBundleId)}</string>
  </array>
`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(input.label)}</string>
${associated}  <key>ProgramArguments</key>
  <array>
${strings(input.programArguments)}
  </array>
  <key>WorkingDirectory</key>
  <string>${escapeXml(input.workingDirectory)}</string>
  <key>EnvironmentVariables</key>
  <dict>
${env}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>StandardOutPath</key>
  <string>${escapeXml(input.outLog)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(input.errLog)}</string>
</dict>
</plist>
`;
}

/** The value of one EnvironmentVariables key in a plist we wrote */
export function readPlistEnv(plist: string, key: string): string | undefined {
  const match = new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(plist);
  if (!match) return undefined;
  return match[1]
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

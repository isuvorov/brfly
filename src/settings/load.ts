import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { stripCommentKeys, toEnvironment, type UserConfig, userConfigSchema } from './schema.js';

/** `$BRFLY_CONFIG`, then the XDG config dir — where `gh` and `starship` keep theirs */
export function configPath(
  home: string = homedir(),
  env: Record<string, string | undefined> = process.env,
): string {
  if (env.BRFLY_CONFIG) return env.BRFLY_CONFIG;
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'brfly', 'config.json');
}

export function parseUserConfig(text: string, path: string): UserConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`${path} is not valid JSON: ${String(err)}`);
  }
  const result = userConfigSchema.safeParse(stripCommentKeys(raw));
  if (!result.success) throw new Error(`${path} is invalid:\n${z.prettifyError(result.error)}`);
  return result.data;
}

export interface AppliedConfig {
  path: string;
  loaded: boolean;
  /** Env names that took their value from the file: the daemon must not freeze them */
  keys: string[];
  warnings: string[];
}

/** Copies the file into the env, never over a variable already set */
export function applyUserConfig(
  env: Record<string, string | undefined> = process.env,
  path: string = configPath(homedir(), env),
): AppliedConfig {
  const applied: AppliedConfig = { path, loaded: false, keys: [], warnings: [] };
  if (!existsSync(path)) return applied;
  const config = parseUserConfig(readFileSync(path, 'utf-8'), path);
  applied.loaded = true;
  // Same rule as ssh: a file holding keys is not for other users' eyes
  const mode = statSync(path).mode & 0o777;
  if (mode & 0o077 && (config.apiKey || config.llm?.apiKey)) {
    applied.warnings.push(
      `${path} holds keys and is readable by other users — run "chmod 600 ${path}"`,
    );
  }
  for (const { name, value } of toEnvironment(config)) {
    if (env[name]) continue;
    env[name] = value;
    applied.keys.push(name);
  }
  return applied;
}

let current: AppliedConfig | undefined;

/** Applied once per process, before anything reads process.env */
export function loadUserConfig(): AppliedConfig {
  current ??= applyUserConfig();
  return current;
}

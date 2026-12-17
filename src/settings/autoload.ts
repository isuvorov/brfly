import { loadUserConfig } from './load.js';

/**
 * Side-effect import, the first line of cli.ts: config.ts computes its defaults from
 * process.env at import time, so the config file has to be in the env before that.
 */
try {
  for (const warning of loadUserConfig().warnings) process.stderr.write(`brfly: ⚠ ${warning}\n`);
} catch (err) {
  // A broken config must not start a server with the wrong key: stop and say why
  process.stderr.write(`brfly: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}

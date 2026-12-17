import { isClientAbort } from './errors.js';
import { logError } from './logger.js';

let installed = false;

/**
 * A long-lived process (`brfly serve`, `brfly mcp`) must survive stray errors: a client that
 * hung up mid-stream, a rejected promise deep in a dependency, a closed stdout. Without these
 * handlers one of them kills the server and the queue with it.
 */
export function installProcessGuards(): void {
  if (installed) return;
  installed = true;
  const onError = (label: string) => (err: unknown) => {
    if (isClientAbort(err)) return;
    logError(`${label} — the server stays up`, err);
  };
  process.on('unhandledRejection', onError('Unhandled promise rejection'));
  process.on('uncaughtException', onError('Uncaught exception'));
  // `brfly serve | head` or a closed terminal must not take the server down either
  process.stdout.on('error', () => {});
  process.stderr.on('error', () => {});
}

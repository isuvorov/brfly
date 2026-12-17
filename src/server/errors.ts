/**
 * Anything can be thrown or rejected in JS, `undefined` included. These helpers turn any
 * value into readable text, so a long-lived server never logs a bare "error: undefined".
 */

const MAX_STACK_LINES = 8;
const MAX_CAUSE_DEPTH = 3;

/** One line, safe for an HTTP response or a log line */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || err.name || 'Error';
  if (typeof err === 'string') return err || 'Empty error string';
  if (err === undefined) return 'undefined (thrown without a reason)';
  if (err === null) return 'null (thrown without a reason)';
  if (typeof err === 'object') {
    const message = (err as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
    try {
      return JSON.stringify(err) ?? String(err);
    } catch {
      return String(err);
    }
  }
  return String(err);
}

/** Several lines: message, code, the top of the stack, and the cause chain */
export function formatError(err: unknown, depth = 0): string {
  if (depth > MAX_CAUSE_DEPTH) return '… (cause chain truncated)';
  if (!(err instanceof Error)) return `${errorMessage(err)}  [typeof ${typeof err}]`;

  const lines = [`${err.name}: ${errorMessage(err)}`];
  const code = (err as { code?: unknown }).code;
  if (code !== undefined) lines.push(`code: ${String(code)}`);
  const frames = (err.stack ?? '')
    .split('\n')
    .slice(1)
    .map((line) => line.trim())
    .filter(Boolean);
  lines.push(...frames.slice(0, MAX_STACK_LINES));
  if (frames.length > MAX_STACK_LINES) lines.push(`… ${frames.length - MAX_STACK_LINES} more`);
  const cause = (err as { cause?: unknown }).cause;
  if (cause !== undefined) {
    lines.push('caused by:');
    lines.push(
      ...formatError(cause, depth + 1)
        .split('\n')
        .map((line) => `  ${line}`),
    );
  }
  return lines.join('\n');
}

const ABORT_CODES = new Set([
  'ABORT_ERR',
  'ECONNABORTED',
  'ECONNRESET',
  'EPIPE',
  'ERR_STREAM_PREMATURE_CLOSE',
]);

/** The everyday "client hung up mid-response": normal for MCP streams and proxy timeouts */
export function isClientAbort(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const { name, code, message } = err as { name?: unknown; code?: unknown; message?: unknown };
  if (name === 'AbortError' || name === 'TimeoutError') return true;
  if (typeof code === 'string' && ABORT_CODES.has(code)) return true;
  return typeof message === 'string' && /abort|premature close|broken pipe/i.test(message);
}

/** Thrown when the caller went away before or while its audio was recognized */
export class CancelledError extends Error {
  constructor(message = 'The client went away; the transcription was cancelled') {
    super(message);
    this.name = 'AbortError';
  }
}

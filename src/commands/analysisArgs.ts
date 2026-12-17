import type { Options } from 'yargs';
import type { AnalysisOptions } from '../types.js';

/**
 * `speakers` as typed by a person or sent in a form field: on/auto/true → find out how many,
 * a number → exactly that many, off/false/0/no → skip. Anything else is a mistake worth saying.
 */
export function parseSpeakers(
  value: unknown,
  fallback: boolean | number = false,
): boolean | number {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  const text = String(value).trim().toLowerCase();
  if (['auto', 'on', 'true', 'yes', '1'].includes(text)) return true;
  if (['off', 'false', 'no', '0', 'none'].includes(text)) return false;
  const count = Number(text);
  if (Number.isInteger(count) && count > 1 && count <= 20) return count;
  throw new Error(`speakers must be auto, off or a number of speakers (2–20), got "${value}"`);
}

export function parseFlag(value: unknown, fallback = false): boolean {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  const text = String(value).trim().toLowerCase();
  if (['on', 'true', 'yes', '1'].includes(text)) return true;
  if (['off', 'false', 'no', '0'].includes(text)) return false;
  throw new Error(`expected true or false, got "${value}"`);
}

/** `--speakers [auto|N]`, `--no-speakers`, `--events`/`--no-events`, shared by `brfly t` and `brfly serve` */
export function analysisArgOptions(defaults: { speakers: string; events: boolean }) {
  return {
    speakers: {
      type: 'string',
      description:
        'Who speaks: auto, a number of speakers, or off (--no-speakers). Known voices get names (brfly voices)',
      default: defaults.speakers,
    },
    events: {
      type: 'boolean',
      description: 'Mark music, laughter, applause and other sounds (--no-events to skip)',
      default: defaults.events,
    },
  } satisfies Record<string, Options>;
}

export function pickAnalysisArgs(argv: {
  speakers?: string | boolean;
  events?: boolean;
}): AnalysisOptions {
  return { speakers: parseSpeakers(argv.speakers), events: Boolean(argv.events) };
}

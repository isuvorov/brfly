import type { SoundEvent } from '../types.js';

/**
 * Non-speech sounds worth a line in a transcript, from per-window AudioSet tags (CED).
 * Pure: the tags come from audioAnalysis.ts. Most of AudioSet is noise for a transcript
 * (keyboard clicks, breathing, "speech" itself), so only these classes are reported, each
 * under a short label, and only above a confidence and length.
 */

export interface WindowTags {
  start: number;
  end: number;
  tags: Array<{ name: string; prob: number }>;
}

interface SoundClass {
  label: string;
  /** Lowest probability that counts */
  minScore: number;
  /** Shortest event, seconds (merged consecutive windows) */
  minSeconds: number;
}

const music = { label: 'music', minScore: 0.5, minSeconds: 4 };

/** AudioSet class name → what the transcript says */
export const SOUND_CLASSES: Record<string, SoundClass> = {
  Music: music,
  'Musical instrument': music,
  'Background music': music,
  'Theme music': music,
  'Jingle (music)': { label: 'jingle', minScore: 0.4, minSeconds: 0 },
  Singing: { label: 'singing', minScore: 0.5, minSeconds: 3 },
  Song: { label: 'singing', minScore: 0.5, minSeconds: 3 },
  'A capella': { label: 'singing', minScore: 0.5, minSeconds: 3 },
  'Vocal music': music,
  Laughter: { label: 'laughter', minScore: 0.4, minSeconds: 0 },
  Snicker: { label: 'laughter', minScore: 0.4, minSeconds: 0 },
  'Chuckle, chortle': { label: 'laughter', minScore: 0.4, minSeconds: 0 },
  'Baby laughter': { label: 'laughter', minScore: 0.4, minSeconds: 0 },
  Giggle: { label: 'laughter', minScore: 0.4, minSeconds: 0 },
  'Belly laugh': { label: 'laughter', minScore: 0.4, minSeconds: 0 },
  Applause: { label: 'applause', minScore: 0.4, minSeconds: 0 },
  Clapping: { label: 'applause', minScore: 0.5, minSeconds: 0 },
  Cheering: { label: 'cheering', minScore: 0.4, minSeconds: 0 },
  'Crying, sobbing': { label: 'crying', minScore: 0.5, minSeconds: 0 },
  'Baby cry, infant cry': { label: 'crying', minScore: 0.5, minSeconds: 0 },
  Telephone: { label: 'phone', minScore: 0.5, minSeconds: 0 },
  'Telephone bell ringing': { label: 'phone ringing', minScore: 0.4, minSeconds: 0 },
  Ringtone: { label: 'phone ringing', minScore: 0.4, minSeconds: 0 },
  Doorbell: { label: 'doorbell', minScore: 0.5, minSeconds: 0 },
  Dog: { label: 'dog', minScore: 0.5, minSeconds: 0 },
  Bark: { label: 'dog', minScore: 0.5, minSeconds: 0 },
  Cat: { label: 'cat', minScore: 0.5, minSeconds: 0 },
  Siren: { label: 'siren', minScore: 0.5, minSeconds: 0 },
  'Civil defense siren': { label: 'siren', minScore: 0.5, minSeconds: 0 },
  'Police car (siren)': { label: 'siren', minScore: 0.5, minSeconds: 0 },
  'Ambulance (siren)': { label: 'siren', minScore: 0.5, minSeconds: 0 },
  'Fire engine, fire truck (siren)': { label: 'siren', minScore: 0.5, minSeconds: 0 },
  'Smoke detector, smoke alarm': { label: 'alarm', minScore: 0.5, minSeconds: 0 },
  Meow: { label: 'cat', minScore: 0.5, minSeconds: 0 },
  Alarm: { label: 'alarm', minScore: 0.5, minSeconds: 0 },
  Explosion: { label: 'explosion', minScore: 0.5, minSeconds: 0 },
  'Gunshot, gunfire': { label: 'gunshot', minScore: 0.5, minSeconds: 0 },
  Vehicle: { label: 'traffic', minScore: 0.6, minSeconds: 10 },
  'Traffic noise, roadway noise': { label: 'traffic', minScore: 0.5, minSeconds: 10 },
  Rain: { label: 'rain', minScore: 0.5, minSeconds: 10 },
};

/**
 * A window with singing is not also "music": the narrower label wins, even when singing is
 * only likely there (≥ 0.3), so the edges of a song do not come out as separate "music"
 */
const SUPPRESSED_BY: Record<string, string[]> = { music: ['singing'] };
const SUPPRESS_SCORE = 0.3;

/** Windows → events: consecutive windows with the same label merge, short ones are dropped */
export function mergeSoundEvents(
  windows: WindowTags[],
  classes: Record<string, SoundClass> = SOUND_CLASSES,
): SoundEvent[] {
  const open = new Map<string, SoundEvent>();
  const done: SoundEvent[] = [];
  const close = (label: string) => {
    const event = open.get(label);
    if (!event) return;
    open.delete(label);
    const minSeconds = Object.values(classes).find((c) => c.label === label)?.minSeconds ?? 0;
    if (event.end - event.start >= minSeconds) done.push(event);
  };
  for (const window of windows) {
    const here = new Map<string, { source: string; score: number }>();
    for (const tag of window.tags) {
      const cls = classes[tag.name];
      if (!cls || tag.prob < cls.minScore) continue;
      const seen = here.get(cls.label);
      if (!seen || tag.prob > seen.score)
        here.set(cls.label, { source: tag.name, score: tag.prob });
    }
    for (const [label, by] of Object.entries(SUPPRESSED_BY)) {
      const present = window.tags.some(
        (tag) => tag.prob >= SUPPRESS_SCORE && by.includes(classes[tag.name]?.label ?? ''),
      );
      if (present) here.delete(label);
    }
    for (const label of [...open.keys()]) if (!here.has(label)) close(label);
    for (const [label, { source, score }] of here) {
      const event = open.get(label);
      if (event && event.end >= window.start - 0.01) {
        event.end = window.end;
        event.score = Math.max(event.score, Number(score.toFixed(2)));
      } else {
        open.set(label, {
          start: window.start,
          end: window.end,
          label,
          source,
          score: Number(score.toFixed(2)),
        });
      }
    }
  }
  for (const label of [...open.keys()]) close(label);
  return done.sort((a, b) => a.start - b.start);
}

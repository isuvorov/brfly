import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DATA_HOME } from '../config.js';
import { SPEAKER_MODEL } from '../models/registry.js';
import { normalize } from './speakers.js';

/**
 * The voice library: a fingerprint per known person, so transcripts say "Игорь" instead of
 * "S1". One JSON file under the data dir; fingerprints only make sense for the model that made
 * them, so the file records it.
 */

export interface StoredVoice {
  name: string;
  /** Normalized mean fingerprint */
  vector: number[];
  /** Seconds of speech behind it */
  seconds: number;
  updated: string;
}

export interface VoiceLibrary {
  model: string;
  voices: StoredVoice[];
}

export function voicesFile(env: Record<string, string | undefined> = process.env): string {
  return env.BRFLY_VOICES_FILE || join(DATA_HOME, 'brfly', 'voices.json');
}

export async function loadVoices(file = voicesFile()): Promise<VoiceLibrary> {
  try {
    const library = JSON.parse(await readFile(file, 'utf-8')) as VoiceLibrary;
    if (library.model !== SPEAKER_MODEL) {
      throw new Error(
        `${file} holds fingerprints of ${library.model}, brfly now uses ${SPEAKER_MODEL}: add the voices again`,
      );
    }
    return library;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { model: SPEAKER_MODEL, voices: [] };
    throw error;
  }
}

export async function saveVoices(library: VoiceLibrary, file = voicesFile()): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, `${JSON.stringify(library, null, 1)}\n`);
  await rename(tmp, file);
}

/**
 * Adds speech to a voice: a new name is created, a known one is averaged with what it had,
 * weighted by seconds — more samples of a person, a steadier fingerprint.
 */
export function addVoice(
  library: VoiceLibrary,
  name: string,
  vector: ArrayLike<number>,
  seconds: number,
  now: Date = new Date(),
): VoiceLibrary {
  const fresh = normalize(vector);
  const existing = library.voices.find((v) => v.name === name);
  const voice: StoredVoice = existing
    ? {
        name,
        vector: normalize(existing.vector.map((x, i) => x * existing.seconds + fresh[i] * seconds)),
        seconds: Number((existing.seconds + seconds).toFixed(1)),
        updated: now.toISOString(),
      }
    : { name, vector: fresh, seconds: Number(seconds.toFixed(1)), updated: now.toISOString() };
  return {
    ...library,
    voices: [...library.voices.filter((v) => v.name !== name), voice].sort((a, b) =>
      a.name.localeCompare(b.name),
    ),
  };
}

export function removeVoice(library: VoiceLibrary, name: string): VoiceLibrary {
  if (!library.voices.some((v) => v.name === name)) throw new Error(`No voice named "${name}"`);
  return { ...library, voices: library.voices.filter((v) => v.name !== name) };
}

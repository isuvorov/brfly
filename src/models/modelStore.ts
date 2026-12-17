import { access, mkdir, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { execa } from 'execa';
import { LEGACY_SPEECH_MODELS_DIR, MODEL_SEARCH_DIRS } from '../config.js';
import type { InstalledModel, ModelEntry } from '../types.js';
import { MODEL_CATALOG, modelLocation, modelRequiredFiles, resolveModelName } from './registry.js';

/** Status lines go to stderr: stdout is reserved for transcripts and `brfly list` */
export type Notify = (message: string) => void;
const toStderr: Notify = (message) => process.stderr.write(`${message}\n`);

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function isModelInstalled(entry: ModelEntry, modelsDir: string): Promise<boolean> {
  const present = await Promise.all(modelRequiredFiles(entry, modelsDir).map(fileExists));
  return present.every(Boolean);
}

/**
 * One-time move of models from the old ~/.cache location into the XDG data dir,
 * so an existing download is not repeated. Any failure falls through to a fresh download.
 */
export async function migrateLegacyModels(
  modelsDir: string,
  legacyDir: string = LEGACY_SPEECH_MODELS_DIR,
): Promise<boolean> {
  if (modelsDir === legacyDir) return false;
  if (await fileExists(modelsDir)) return false;
  if (!(await fileExists(legacyDir))) return false;
  try {
    await mkdir(dirname(modelsDir), { recursive: true });
    await rename(legacyDir, modelsDir);
    toStderr(`brfly: moved models ${legacyDir} → ${modelsDir}`);
    return true;
  } catch {
    return false;
  }
}

async function download(url: string, target: string): Promise<void> {
  const partial = `${target}.partial`;
  try {
    await execa('curl', ['-fL', '--progress-bar', '-o', partial, url], { stderr: 'inherit' });
    await rename(partial, target);
  } finally {
    await rm(partial, { force: true });
  }
}

async function downloadArchive(entry: ModelEntry, modelsDir: string): Promise<void> {
  const archive = join(modelsDir, `${entry.path}.tar.bz2`);
  const tmpDir = join(modelsDir, `.extract-${Date.now()}`);
  try {
    await download(entry.url, archive);
    await mkdir(tmpDir, { recursive: true });
    await execa('tar', ['xjf', archive, '-C', tmpDir]);
    const extracted = join(tmpDir, entry.path);
    if (!(await fileExists(extracted))) {
      throw new Error(`Archive for ${entry.name} has no ${entry.path}/ directory`);
    }
    await rm(modelLocation(entry, modelsDir), { recursive: true, force: true });
    await rename(extracted, modelLocation(entry, modelsDir));
  } finally {
    await rm(archive, { force: true });
    await rm(tmpDir, { recursive: true, force: true });
  }
}

export type PullStatus = 'pulled' | 'exists';

/**
 * Downloads a model (and the models it requires) into modelsDir, like `ollama pull`.
 * Already installed models are left untouched, so a read-only models dir works.
 */
export async function pullModel(
  entry: ModelEntry,
  modelsDir: string,
  notify: Notify = toStderr,
  catalog: readonly ModelEntry[] = MODEL_CATALOG,
): Promise<PullStatus> {
  for (const name of entry.requires ?? []) {
    await pullModel(resolveModelName(name, catalog), modelsDir, notify, catalog);
  }
  if (await isModelInstalled(entry, modelsDir)) return 'exists';

  await migrateLegacyModels(modelsDir);
  // The legacy dir may have brought the model along
  if (await isModelInstalled(entry, modelsDir)) return 'exists';

  await mkdir(modelsDir, { recursive: true });
  notify(`brfly: pulling ${entry.name} (${formatSize(entry.sizeBytes)}) → ${modelsDir}`);
  if (entry.archive) {
    await downloadArchive(entry, modelsDir);
  } else {
    await download(entry.url, modelLocation(entry, modelsDir));
  }
  if (!(await isModelInstalled(entry, modelsDir))) {
    throw new Error(
      `Downloaded ${entry.name}, but its files are missing in ${modelLocation(entry, modelsDir)}`,
    );
  }
  // Archives keep their build date; `brfly list` should show when the model was pulled
  const now = new Date();
  await utimes(modelLocation(entry, modelsDir), now, now);
  return 'pulled';
}

/** Deletes a model from modelsDir, like `ollama rm`. Returns false if it was not there. */
export async function removeModel(entry: ModelEntry, modelsDir: string): Promise<boolean> {
  const location = modelLocation(entry, modelsDir);
  if (!(await fileExists(location))) return false;
  await rm(location, { recursive: true, force: true });
  return true;
}

async function diskSize(path: string): Promise<number> {
  const info = await stat(path);
  if (!info.isDirectory()) return info.size;
  const entries = await readdir(path);
  const sizes = await Promise.all(entries.map((name) => diskSize(join(path, name))));
  return sizes.reduce((sum, size) => sum + size, 0);
}

async function describeInstalled(
  entry: ModelEntry,
  location: string,
  external: boolean,
): Promise<InstalledModel> {
  const info = await stat(location);
  return { entry, location, sizeBytes: await diskSize(location), modifiedAt: info.mtime, external };
}

/**
 * Installed models, like `ollama list`. Whisper models from other known dirs
 * (Homebrew whisper-cpp etc.) are listed too, marked as external.
 */
export async function listInstalledModels(
  modelsDir: string,
  searchDirs: readonly string[] = MODEL_SEARCH_DIRS,
  catalog: readonly ModelEntry[] = MODEL_CATALOG,
): Promise<InstalledModel[]> {
  const result: InstalledModel[] = [];
  for (const entry of catalog) {
    if (await isModelInstalled(entry, modelsDir)) {
      result.push(await describeInstalled(entry, modelLocation(entry, modelsDir), false));
      continue;
    }
    if (entry.engine !== 'whisper') continue;
    for (const dir of searchDirs) {
      if (dir === modelsDir) continue;
      const candidate = modelLocation(entry, dir);
      if (await fileExists(candidate)) {
        result.push(await describeInstalled(entry, candidate, true));
        break;
      }
    }
  }
  return result;
}

/** Path to an installed whisper .bin (brfly's models dir, then other known dirs), or undefined */
export async function findWhisperModel(
  entry: ModelEntry,
  modelsDir: string,
  searchDirs: readonly string[] = MODEL_SEARCH_DIRS,
): Promise<string | undefined> {
  for (const dir of [modelsDir, ...searchDirs]) {
    const candidate = modelLocation(entry, dir);
    if (await fileExists(candidate)) return candidate;
  }
  return undefined;
}

/**
 * Path to a whisper .bin: brfly's models dir first, then other known dirs,
 * otherwise it is pulled (like `ollama run` pulls a missing model).
 */
export async function ensureWhisperModel(
  entry: ModelEntry,
  modelsDir: string,
  searchDirs: readonly string[] = MODEL_SEARCH_DIRS,
  notify: Notify = toStderr,
): Promise<string> {
  const found = await findWhisperModel(entry, modelsDir, searchDirs);
  if (found) return found;
  await pullModel(entry, modelsDir, notify);
  return modelLocation(entry, modelsDir);
}

export function formatSize(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  const digits = unit >= 3 && value < 10 ? 1 : 0;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

/** ollama-style relative time: "2 hours ago" */
export function formatAge(date: Date, now: Date = new Date()): string {
  const seconds = Math.max(0, Math.round((now.getTime() - date.getTime()) / 1000));
  const steps: Array<[number, string]> = [
    [60 * 60 * 24 * 365, 'year'],
    [60 * 60 * 24 * 30, 'month'],
    [60 * 60 * 24 * 7, 'week'],
    [60 * 60 * 24, 'day'],
    [60 * 60, 'hour'],
    [60, 'minute'],
  ];
  for (const [size, unit] of steps) {
    const count = Math.floor(seconds / size);
    if (count >= 1) return count === 1 ? `1 ${unit} ago` : `${count} ${unit}s ago`;
  }
  return 'Just now';
}

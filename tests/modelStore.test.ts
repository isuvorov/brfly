import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import {
  ensureWhisperModel,
  formatAge,
  formatSize,
  isModelInstalled,
  listInstalledModels,
  migrateLegacyModels,
  pullModel,
  removeModel,
} from '../src/models/modelStore.js';
import type { ModelEntry } from '../src/types.js';

let root: string;
let modelsDir: string;
let source: string;
const quiet = () => {};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'brfly-store-'));
  modelsDir = join(root, 'models');
  source = join(root, 'source');
  await mkdir(source, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

// Fake catalog served over file:// so pulls need no network
async function fileModel(
  name: string,
  path: string,
  content: string,
  requires?: string[],
): Promise<ModelEntry> {
  await writeFile(join(source, path), content);
  return {
    name,
    engine: name.startsWith('whisper') ? 'whisper' : 'vad',
    description: '',
    sizeBytes: content.length,
    url: `file://${join(source, path)}`,
    path,
    archive: false,
    files: [],
    requires,
  };
}

async function archiveModel(name: string, dir: string, requires?: string[]): Promise<ModelEntry> {
  const build = join(root, 'build');
  await mkdir(join(build, dir), { recursive: true });
  await writeFile(join(build, dir, 'model.onnx'), 'weights');
  await writeFile(join(build, dir, 'tokens.txt'), 'tokens');
  await execa('tar', ['cjf', join(source, `${dir}.tar.bz2`), '-C', build, dir]);
  return {
    name,
    engine: 'gigaam',
    description: '',
    sizeBytes: 1,
    url: `file://${join(source, `${dir}.tar.bz2`)}`,
    path: dir,
    archive: true,
    files: ['model.onnx', 'tokens.txt'],
    requires,
  };
}

describe('pullModel', () => {
  test('downloads a single-file model and is idempotent', async () => {
    const entry = await fileModel('whisper:fake', 'ggml-fake.bin', 'bin');
    expect(await pullModel(entry, modelsDir, quiet, [entry])).toBe('pulled');
    expect(await readFile(join(modelsDir, 'ggml-fake.bin'), 'utf-8')).toBe('bin');
    expect(existsSync(join(modelsDir, 'ggml-fake.bin.partial'))).toBe(false);
    expect(await pullModel(entry, modelsDir, quiet, [entry])).toBe('exists');
  });

  test('extracts an archive model with its requirements', async () => {
    const vad = await fileModel('fake-vad', 'vad.onnx', 'vad');
    const entry = await archiveModel('gigaam:fake', 'fake-model', ['fake-vad']);
    const notes: string[] = [];
    expect(await pullModel(entry, modelsDir, (m) => notes.push(m), [entry, vad])).toBe('pulled');
    expect(await isModelInstalled(entry, modelsDir)).toBe(true);
    expect(await isModelInstalled(vad, modelsDir)).toBe(true);
    expect(notes.map((n) => n.split(' (')[0])).toEqual([
      'brfly: pulling fake-vad',
      'brfly: pulling gigaam:fake',
    ]);
    // Only the model itself is left, no archive or temp dirs
    expect(
      (await Array.fromAsync(new Bun.Glob('*').scan({ cwd: modelsDir, onlyFiles: false }))).sort(),
    ).toEqual(['fake-model', 'vad.onnx']);
  });

  test('stamps the pull time on extracted models', async () => {
    const entry = await archiveModel('gigaam:fake', 'fake-model');
    const before = Date.now() - 1000;
    await pullModel(entry, modelsDir, quiet, [entry]);
    expect((await stat(join(modelsDir, 'fake-model'))).mtimeMs).toBeGreaterThan(before);
  });

  test('fails on a broken download and leaves nothing behind', async () => {
    const entry: ModelEntry = {
      name: 'whisper:missing',
      engine: 'whisper',
      description: '',
      sizeBytes: 1,
      url: `file://${join(source, 'nope.bin')}`,
      path: 'nope.bin',
      archive: false,
      files: [],
    };
    await expect(pullModel(entry, modelsDir, quiet, [entry])).rejects.toThrow();
    expect(existsSync(join(modelsDir, 'nope.bin'))).toBe(false);
    expect(existsSync(join(modelsDir, 'nope.bin.partial'))).toBe(false);
  });

  test('does not touch the models dir when everything is installed', async () => {
    const entry = await fileModel('whisper:fake', 'ggml-fake.bin', 'bin');
    await mkdir(modelsDir, { recursive: true });
    await writeFile(join(modelsDir, 'ggml-fake.bin'), 'local');
    expect(await pullModel(entry, modelsDir, quiet, [entry])).toBe('exists');
    expect(await readFile(join(modelsDir, 'ggml-fake.bin'), 'utf-8')).toBe('local');
  });
});

describe('removeModel', () => {
  test('deletes installed models and reports missing ones', async () => {
    const entry = await archiveModel('gigaam:fake', 'fake-model');
    await pullModel(entry, modelsDir, quiet, [entry]);
    expect(await removeModel(entry, modelsDir)).toBe(true);
    expect(existsSync(join(modelsDir, 'fake-model'))).toBe(false);
    expect(await removeModel(entry, modelsDir)).toBe(false);
  });
});

describe('listInstalledModels', () => {
  test('lists local models with size and external whisper models', async () => {
    const local = await archiveModel('gigaam:fake', 'fake-model');
    const external = await fileModel('whisper:ext', 'ggml-ext.bin', 'external');
    const absent = await fileModel('whisper:absent', 'ggml-absent.bin', 'x');
    const brewDir = join(root, 'brew');
    await mkdir(brewDir, { recursive: true });
    await writeFile(join(brewDir, 'ggml-ext.bin'), 'external');
    await pullModel(local, modelsDir, quiet, [local]);

    const list = await listInstalledModels(
      modelsDir,
      [modelsDir, brewDir],
      [local, external, absent],
    );
    expect(list.map((m) => [m.entry.name, m.external, m.sizeBytes])).toEqual([
      ['gigaam:fake', false, 'weights'.length + 'tokens'.length],
      ['whisper:ext', true, 'external'.length],
    ]);
    expect(list[1].location).toBe(join(brewDir, 'ggml-ext.bin'));
  });

  test('skips partially extracted models', async () => {
    const entry = await archiveModel('gigaam:fake', 'fake-model');
    await mkdir(join(modelsDir, 'fake-model'), { recursive: true });
    await writeFile(join(modelsDir, 'fake-model', 'model.onnx'), 'w');
    expect(await listInstalledModels(modelsDir, [], [entry])).toEqual([]);
  });
});

describe('ensureWhisperModel', () => {
  test('prefers the models dir, then other dirs, without downloading', async () => {
    const entry = await fileModel('whisper:fake', 'ggml-fake.bin', 'remote');
    const brewDir = join(root, 'brew');
    await mkdir(brewDir, { recursive: true });
    await writeFile(join(brewDir, 'ggml-fake.bin'), 'brew');
    expect(await ensureWhisperModel(entry, modelsDir, [brewDir], quiet)).toBe(
      join(brewDir, 'ggml-fake.bin'),
    );
    expect(existsSync(modelsDir)).toBe(false);

    await mkdir(modelsDir, { recursive: true });
    await writeFile(join(modelsDir, 'ggml-fake.bin'), 'local');
    expect(await ensureWhisperModel(entry, modelsDir, [brewDir], quiet)).toBe(
      join(modelsDir, 'ggml-fake.bin'),
    );
  });
});

describe('migrateLegacyModels', () => {
  let legacyDir: string;
  let dataDir: string;

  beforeEach(() => {
    legacyDir = join(root, '.cache', 'brfly', 'models');
    dataDir = join(root, '.local', 'share', 'brfly', 'models');
  });

  test('moves the old cache dir into the data dir', async () => {
    await mkdir(legacyDir, { recursive: true });
    await writeFile(join(legacyDir, 'silero_vad.onnx'), 'vad');
    expect(await migrateLegacyModels(dataDir, legacyDir)).toBe(true);
    expect(existsSync(join(dataDir, 'silero_vad.onnx'))).toBe(true);
    expect(existsSync(legacyDir)).toBe(false);
  });

  test('is a no-op when the data dir already exists', async () => {
    await mkdir(legacyDir, { recursive: true });
    await mkdir(dataDir, { recursive: true });
    expect(await migrateLegacyModels(dataDir, legacyDir)).toBe(false);
    expect(existsSync(legacyDir)).toBe(true);
  });

  test('is a no-op when there is nothing to migrate', async () => {
    expect(await migrateLegacyModels(dataDir, legacyDir)).toBe(false);
    expect(existsSync(dataDir)).toBe(false);
  });

  test('is a no-op when both dirs are the same', async () => {
    await mkdir(legacyDir, { recursive: true });
    expect(await migrateLegacyModels(legacyDir, legacyDir)).toBe(false);
    expect(existsSync(legacyDir)).toBe(true);
  });
});

describe('formatSize', () => {
  test('uses decimal units like ollama', () => {
    expect(formatSize(643854)).toBe('644 KB');
    expect(formatSize(166999918)).toBe('167 MB');
    expect(formatSize(3095033483)).toBe('3.1 GB');
    expect(formatSize(12)).toBe('12 B');
  });
});

describe('formatAge', () => {
  const now = new Date('2026-12-08T12:00:00Z');
  const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000);

  test('formats relative time', () => {
    expect(formatAge(ago(5), now)).toBe('Just now');
    expect(formatAge(ago(60), now)).toBe('1 minute ago');
    expect(formatAge(ago(3 * 3600), now)).toBe('3 hours ago');
    expect(formatAge(ago(8 * 86400), now)).toBe('1 week ago');
    expect(formatAge(ago(400 * 86400), now)).toBe('1 year ago');
  });

  test('treats future dates as now', () => {
    expect(formatAge(ago(-100), now)).toBe('Just now');
  });
});

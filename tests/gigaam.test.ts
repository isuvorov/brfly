import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getGigaamModelPaths, resolveModelName } from '../src/models/registry.js';
import { ensureGigaamModels } from '../src/stt/gigaam.js';

describe('ensureGigaamModels', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'brfly-ensure-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test('returns paths without writing when every model file is present', async () => {
    const modelsDir = join(root, 'models');
    const paths = getGigaamModelPaths(modelsDir);
    await mkdir(join(modelsDir, resolveModelName('gigaam').path), { recursive: true });
    for (const file of [paths.vad, paths.encoder, paths.decoder, paths.joiner, paths.tokens]) {
      await writeFile(file, 'stub');
    }
    const legacyDir = join(root, 'legacy');
    await mkdir(legacyDir, { recursive: true });

    const result = await ensureGigaamModels(modelsDir);
    expect(result).toEqual(paths);
    // No migration attempted, no temp/partial files created
    expect(existsSync(legacyDir)).toBe(true);
    expect(existsSync(`${paths.vad}.partial`)).toBe(false);
  });

  test('uses the requested GigaAM version', async () => {
    const modelsDir = join(root, 'models');
    const v2 = resolveModelName('gigaam:v2');
    const paths = getGigaamModelPaths(modelsDir, v2);
    await mkdir(join(modelsDir, v2.path), { recursive: true });
    for (const file of [paths.vad, paths.encoder, paths.decoder, paths.joiner, paths.tokens]) {
      await writeFile(file, 'stub');
    }
    expect(await ensureGigaamModels(modelsDir, v2)).toEqual(paths);
  });
});

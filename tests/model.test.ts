import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveModelPath } from '../src/models/model.js';

describe('model', () => {
  test('resolveModelPath returns an existing explicit path', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'brfly-model-'));
    const modelPath = join(dir, 'ggml-tiny.bin');
    await writeFile(modelPath, 'stub');
    try {
      expect(await resolveModelPath('tiny', modelPath)).toBe(modelPath);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('resolveModelPath throws for missing explicit path', async () => {
    await expect(resolveModelPath('tiny', '/nonexistent/path/model.bin')).rejects.toThrow(
      'not found at explicit path',
    );
  });

  test('resolveModelPath throws with download instructions for missing model', async () => {
    await expect(resolveModelPath('nonexistent-model-xyz')).rejects.toThrow(
      'brfly pull whisper:nonexistent-model-xyz',
    );
  });
});

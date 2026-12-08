import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  discoverFiles,
  formatPathForLog,
  getFilesStatus,
  isSupportedExtension,
} from '../src/utils/files.js';
import { TEST_ASSETS_DIR, TEST_MOV_FILE, TEST_MOV_NAME, TESTS_DIR } from './helpers.js';

describe('files', () => {
  test('isSupportedExtension accepts .mov and .mp3', () => {
    expect(isSupportedExtension('.mov')).toBe(true);
    expect(isSupportedExtension('.mp3')).toBe(true);
  });

  test('isSupportedExtension rejects other extensions', () => {
    expect(isSupportedExtension('.txt')).toBe(false);
    expect(isSupportedExtension('.wav')).toBe(false);
    expect(isSupportedExtension('.mp4')).toBe(false);
  });

  test('formatPathForLog returns basename when same dir', () => {
    expect(formatPathForLog('/foo/bar/file.mov', '/foo/bar')).toBe('file.mov');
  });

  test('formatPathForLog returns full path when different dir', () => {
    expect(formatPathForLog('/foo/bar/file.mov', '/other')).toBe('/foo/bar/file.mov');
  });

  test('discoverFiles finds .mov file in assets dir', async () => {
    const { files, basePath } = await discoverFiles(TEST_ASSETS_DIR);
    expect(files).toContain(`${TEST_MOV_NAME}.mov`);
    expect(basePath).toBe(TEST_ASSETS_DIR);
  });

  test('discoverFiles works with single file', async () => {
    const { files } = await discoverFiles(TEST_MOV_FILE);
    expect(files).toEqual([`${TEST_MOV_NAME}.mov`]);
  });

  test('discoverFiles throws for unsupported file', async () => {
    await expect(discoverFiles('/dev/null')).rejects.toThrow();
  });

  test('getFilesStatus detects files needing processing', async () => {
    const rawFiles = [`${TEST_MOV_NAME}.mov`];
    const statuses = await getFilesStatus(rawFiles, TEST_ASSETS_DIR, TESTS_DIR, 'tiny');
    expect(statuses.length).toBe(1);
    expect(statuses[0].name).toBe(TEST_MOV_NAME);
    expect(statuses[0].hasMov).toBe(true);
    expect(statuses[0].needsProcessing).toBe(true);
  });
});

describe('getFilesStatus re-render detection', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'brfly-files-test-'));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  test('marks file as needing processing when brief JSON exists but MD/HTML missing', async () => {
    // Create mp3, txt, and brief.json — but NOT brief.md or brief.html
    await writeFile(join(tmpDir, 'test.mp3'), 'fake', 'utf-8');
    await writeFile(join(tmpDir, 'test.large-v3.txt'), 'transcript', 'utf-8');
    await writeFile(join(tmpDir, 'test.large-v3.llama3-8b.brief.json'), '{}', 'utf-8');

    const statuses = await getFilesStatus(['test.mp3'], tmpDir, tmpDir, 'large-v3', {
      brief: true,
      ollamaModels: ['llama3:8b'],
    });

    expect(statuses.length).toBe(1);
    expect(statuses[0].needsProcessing).toBe(true);
    expect(statuses[0].actions).toContain('re-render brief');
  });

  test('marks file as not needing processing when all brief files exist', async () => {
    await writeFile(join(tmpDir, 'test.mp3'), 'fake', 'utf-8');
    await writeFile(join(tmpDir, 'test.large-v3.txt'), 'transcript', 'utf-8');
    await writeFile(join(tmpDir, 'test.large-v3.llama3-8b.brief.json'), '{}', 'utf-8');
    await writeFile(join(tmpDir, 'test.large-v3.llama3-8b.brief.md'), '# Title', 'utf-8');
    await writeFile(join(tmpDir, 'test.large-v3.llama3-8b.brief.html'), '<html></html>', 'utf-8');

    const statuses = await getFilesStatus(['test.mp3'], tmpDir, tmpDir, 'large-v3', {
      brief: true,
      ollamaModels: ['llama3:8b'],
    });

    expect(statuses.length).toBe(1);
    expect(statuses[0].needsProcessing).toBe(false);
    expect(statuses[0].hasBrief).toBe(true);
  });

  test('detects missing HTML for one of multiple ollama models', async () => {
    await writeFile(join(tmpDir, 'test.mp3'), 'fake', 'utf-8');
    await writeFile(join(tmpDir, 'test.large-v3.txt'), 'transcript', 'utf-8');
    // Model 1: all files present
    await writeFile(join(tmpDir, 'test.large-v3.llama3-8b.brief.json'), '{}', 'utf-8');
    await writeFile(join(tmpDir, 'test.large-v3.llama3-8b.brief.md'), '# T', 'utf-8');
    await writeFile(join(tmpDir, 'test.large-v3.llama3-8b.brief.html'), '<html></html>', 'utf-8');
    // Model 2: JSON exists but HTML missing
    await writeFile(join(tmpDir, 'test.large-v3.gemma3-12b.brief.json'), '{}', 'utf-8');
    await writeFile(join(tmpDir, 'test.large-v3.gemma3-12b.brief.md'), '# T', 'utf-8');
    // No .brief.html for gemma3-12b

    const statuses = await getFilesStatus(['test.mp3'], tmpDir, tmpDir, 'large-v3', {
      brief: true,
      ollamaModels: ['llama3:8b', 'gemma3:12b'],
    });

    expect(statuses.length).toBe(1);
    expect(statuses[0].needsProcessing).toBe(true);
    expect(statuses[0].actions).toContain('re-render brief');
  });
});

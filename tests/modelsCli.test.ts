import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { execa } from 'execa';
import {
  formatCatalogTable,
  formatInstalledTable,
  formatTable,
  isModelCommand,
} from '../src/commands/modelsCli.js';
import { resolveModelName } from '../src/models/registry.js';

const CLI = join(import.meta.dir, '..', 'src', 'cli.ts');

describe('isModelCommand', () => {
  test('detects pull, list, ls and rm', () => {
    for (const cmd of ['pull', 'list', 'ls', 'rm']) expect(isModelCommand([cmd])).toBe(true);
  });

  test('keeps batch mode for paths and other args', () => {
    expect(isModelCommand(['tests'])).toBe(false);
    expect(isModelCommand(['t', 'a.ogg'])).toBe(false);
    expect(isModelCommand([])).toBe(false);
  });
});

describe('tables', () => {
  test('aligns columns', () => {
    expect(
      formatTable([
        ['NAME', 'SIZE'],
        ['gigaam:v4', '167 MB'],
      ]),
    ).toBe('NAME        SIZE\ngigaam:v4   167 MB');
  });

  test('installed table shows a source column only for external models', () => {
    const now = new Date('2026-12-08T12:00:00Z');
    const local = {
      entry: resolveModelName('gigaam'),
      location: '/m/x',
      sizeBytes: 248e6,
      modifiedAt: now,
      external: false,
    };
    expect(formatInstalledTable([local], now)).toBe(
      'NAME        SIZE     MODIFIED\ngigaam:v4   248 MB   Just now',
    );

    const brew = {
      ...local,
      entry: resolveModelName('whisper:tiny'),
      location: '/opt/ggml-tiny.bin',
      external: true,
    };
    const lines = formatInstalledTable([local, brew], now).split('\n');
    expect(lines[0]).toMatch(/SOURCE$/);
    expect(lines[2]).toMatch(/\/opt\/ggml-tiny.bin$/);
  });

  test('catalog table marks installed models', () => {
    const table = formatCatalogTable(
      [resolveModelName('gigaam:v4'), resolveModelName('gigaam:v2')],
      new Set(['gigaam:v2']),
    );
    const [, v4, v2] = table.split('\n');
    expect(v4).not.toContain('yes');
    expect(v2).toContain('yes');
  });
});

describe('brfly pull/list/rm CLI', () => {
  test('rejects unknown models on stderr', async () => {
    const result = await execa('bun', ['run', CLI, 'pull', 'gigaam:v9'], { reject: false });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Unknown model "gigaam:v9"');
  });

  test('list -a prints the catalog', async () => {
    const { stdout } = await execa('bun', ['run', CLI, 'list', '-a']);
    expect(stdout.split('\n')[0]).toMatch(/^NAME\s+SIZE\s+INSTALLED\s+DESCRIPTION$/);
    expect(stdout).toContain('gigaam:v4');
    expect(stdout).toContain('whisper:large-v3-turbo');
  });

  test('rm fails for models that are not installed', async () => {
    const result = await execa(
      'bun',
      ['run', CLI, 'rm', 'whisper:tiny', '--models-dir', '/nonexistent'],
      { reject: false },
    );
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('not installed');
  });
});

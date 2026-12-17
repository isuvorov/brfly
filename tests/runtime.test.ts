import { describe, expect, test } from 'bun:test';
import { modelAliases, resolveModelName, servedName } from '../src/models/registry.js';
import { hasCommand, parseModelList, plannedModels } from '../src/server/runtime.js';

describe('served names', () => {
  test('a model is served under its short alias, the catalog name still works', () => {
    expect(servedName(resolveModelName('gigaam:v4'))).toBe('gigaam');
    expect(servedName(resolveModelName('parakeet:v3'))).toBe('parakeet');
    expect(servedName(resolveModelName('whisper:large-v3'))).toBe('whisper');
    expect(servedName(resolveModelName('whisper:large-v3-turbo'))).toBe('whisper:turbo');
    expect(servedName(resolveModelName('gigaam:v3'))).toBe('gigaam:v3');
    expect(modelAliases(resolveModelName('whisper'))).toEqual([
      'whisper:large-v3',
      'whisper:large',
    ]);
  });
});

describe('plannedModels', () => {
  test('the default first, each model once, a -precise name means its base', () => {
    const names = plannedModels('gigaam', ['gigaam-precise', 'parakeet', 'gigaam:v4', 'turbo']);
    expect(names.map((e) => e.name)).toEqual([
      'gigaam:v4',
      'parakeet:v3',
      'whisper:large-v3-turbo',
    ]);
  });

  test('a model that is not speech recognition, or a typo, is an error', () => {
    expect(() => plannedModels('gigaam', ['speaker'])).toThrow('not a speech recognition model');
    expect(() => plannedModels('gigaam', ['parakit'])).toThrow('Unknown model "parakit"');
  });

  test('BRFLY_MODELS takes commas or spaces', () => {
    expect(parseModelList('parakeet, whisper:turbo  gigaam')).toEqual([
      'parakeet',
      'whisper:turbo',
      'gigaam',
    ]);
    expect(parseModelList('')).toEqual([]);
    expect(parseModelList(undefined)).toEqual([]);
  });
});

describe('hasCommand', () => {
  test('looks through PATH', () => {
    expect(hasCommand('sh', '/bin')).toBe(true);
    expect(hasCommand('sh', '/nonexistent')).toBe(false);
  });
});

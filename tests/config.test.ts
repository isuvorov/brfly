import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_LANGUAGE,
  getModelFileName,
  MODEL_SEARCH_DIRS,
  resolveDataHome,
  resolveModelAlias,
  resolveSpeechModelsDir,
  SPEECH_MODELS_DIR,
  SUPPORTED_EXTENSIONS,
} from '../src/config.js';

describe('config', () => {
  test('resolveModelAlias maps large to large-v3', () => {
    expect(resolveModelAlias('large')).toBe('large-v3');
  });

  test('resolveModelAlias passes through unknown models', () => {
    expect(resolveModelAlias('tiny')).toBe('tiny');
    expect(resolveModelAlias('medium')).toBe('medium');
    expect(resolveModelAlias('large-v3')).toBe('large-v3');
  });

  test('getModelFileName returns correct bin name', () => {
    expect(getModelFileName('tiny')).toBe('ggml-tiny.bin');
    expect(getModelFileName('large')).toBe('ggml-large-v3.bin');
    expect(getModelFileName('large-v3')).toBe('ggml-large-v3.bin');
  });

  test('SUPPORTED_EXTENSIONS contains mov and mp3', () => {
    expect(SUPPORTED_EXTENSIONS).toContain('.mov');
    expect(SUPPORTED_EXTENSIONS).toContain('.mp3');
  });

  test('DEFAULT_LANGUAGE is auto', () => {
    expect(DEFAULT_LANGUAGE).toBe('auto');
  });

  test('resolveDataHome follows XDG_DATA_HOME, defaults to ~/.local/share', () => {
    expect(resolveDataHome({}, '/home/u')).toBe('/home/u/.local/share');
    expect(resolveDataHome({ XDG_DATA_HOME: '/data' }, '/home/u')).toBe('/data');
  });

  test('resolveSpeechModelsDir lives in the data dir, never in ~/.cache', () => {
    expect(resolveSpeechModelsDir({}, '/home/u')).toBe('/home/u/.local/share/brfly/models');
    expect(resolveSpeechModelsDir({ XDG_DATA_HOME: '/data' }, '/home/u')).toBe(
      '/data/brfly/models',
    );
    expect(resolveSpeechModelsDir({ BRFLY_MODELS_DIR: '/models' }, '/home/u')).toBe('/models');
    expect(SPEECH_MODELS_DIR).not.toContain('.cache');
  });

  test('MODEL_SEARCH_DIRS starts with the brfly data dir', () => {
    expect(MODEL_SEARCH_DIRS[0]).toBe(SPEECH_MODELS_DIR);
    expect(MODEL_SEARCH_DIRS).toContain('/opt/homebrew/share/whisper-cpp');
  });
});

describe('MODEL_SEARCH_DIRS', () => {
  test('includes the Handy dictation app models dir', () => {
    expect(
      MODEL_SEARCH_DIRS.some((dir) => dir.endsWith('Application Support/com.pais.handy/models')),
    ).toBe(true);
  });
});

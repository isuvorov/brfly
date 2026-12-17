import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  DEFAULT_SPEECH_MODEL,
  getGigaamModelPaths,
  MODEL_ALIASES,
  MODEL_CATALOG,
  modelLocation,
  modelRequiredFiles,
  resolveModelName,
} from '../src/models/registry.js';

describe('resolveModelName', () => {
  test('finds exact names', () => {
    expect(resolveModelName('gigaam:v3').name).toBe('gigaam:v3');
    expect(resolveModelName('whisper:small').name).toBe('whisper:small');
  });

  test('resolves short names to the latest version', () => {
    expect(resolveModelName('gigaam').name).toBe('gigaam:v4');
    expect(resolveModelName('gigaam:latest').name).toBe('gigaam:v4');
    expect(resolveModelName('whisper').name).toBe('whisper:large-v3');
    expect(resolveModelName('whisper:large').name).toBe('whisper:large-v3');
    expect(resolveModelName('whisper:turbo').name).toBe('whisper:large-v3-turbo');
  });

  test('accepts bare whisper sizes from the batch CLI', () => {
    expect(resolveModelName('tiny').name).toBe('whisper:tiny');
    expect(resolveModelName('large').name).toBe('whisper:large-v3');
  });

  test('ignores case and whitespace', () => {
    expect(resolveModelName(' GigaAM:V2 ').name).toBe('gigaam:v2');
  });

  test('lists available models for unknown names', () => {
    expect(() => resolveModelName('gigaam:v9')).toThrow(
      /Unknown model "gigaam:v9". Available: gigaam:v4/,
    );
  });
});

describe('MODEL_CATALOG', () => {
  test('has unique names and valid aliases and requirements', () => {
    const names = MODEL_CATALOG.map((m) => m.name);
    expect(new Set(names).size).toBe(names.length);
    for (const target of Object.values(MODEL_ALIASES)) expect(names).toContain(target);
    for (const m of MODEL_CATALOG) for (const req of m.requires ?? []) expect(names).toContain(req);
  });

  test('default speech model is GigaAM with VAD', () => {
    const entry = resolveModelName(DEFAULT_SPEECH_MODEL);
    expect(entry.engine).toBe('gigaam');
    expect(entry.requires).toEqual(['silero-vad']);
  });

  test('archives list their files, single files list none', () => {
    for (const m of MODEL_CATALOG) {
      expect(m.files.length > 0).toBe(m.archive);
      expect(m.url.endsWith(m.archive ? `${m.path}.tar.bz2` : m.path)).toBe(true);
    }
  });
});

describe('model paths', () => {
  test('archive models require their files inside the model dir', () => {
    const entry = resolveModelName('gigaam:v4');
    expect(modelLocation(entry, '/m')).toBe(join('/m', entry.path));
    expect(modelRequiredFiles(entry, '/m')).toContain(join('/m', entry.path, 'tokens.txt'));
  });

  test('single-file models require the file itself', () => {
    expect(modelRequiredFiles(resolveModelName('whisper:tiny'), '/m')).toEqual([
      join('/m', 'ggml-tiny.bin'),
    ]);
  });

  test('getGigaamModelPaths defaults to the latest GigaAM and shares the VAD', () => {
    const v4 = getGigaamModelPaths('/m');
    const v2 = getGigaamModelPaths('/m', resolveModelName('gigaam:v2'));
    expect(v4.encoder).toBe(join('/m', resolveModelName('gigaam:v4').path, 'encoder.int8.onnx'));
    expect(v2.encoder).toBe(join('/m', resolveModelName('gigaam:v2').path, 'encoder.int8.onnx'));
    expect(v4.vad).toBe(v2.vad);
  });
});

describe('parakeet and whisper VAD entries', () => {
  test('parakeet:v3 is a 128-bin transducer behind Silero VAD', () => {
    const entry = resolveModelName('parakeet');
    expect(entry.name).toBe('parakeet:v3');
    expect(entry.requires).toEqual(['silero-vad']);
    const paths = getGigaamModelPaths('/m', entry);
    expect(paths.featureDim).toBe(128);
    expect(paths.decoder).toBe('/m/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/decoder.int8.onnx');
    expect(paths.vad).toBe('/m/silero_vad.onnx');
  });

  test('GigaAM keeps 80 bins; whisper models have no transducer paths', () => {
    expect(getGigaamModelPaths('/m').featureDim).toBe(80);
    expect(() => getGigaamModelPaths('/m', resolveModelName('whisper:tiny'))).toThrow();
  });

  test('ggml Silero VAD for whisper-cli is a single file', () => {
    const entry = resolveModelName('silero-vad:ggml');
    expect(entry.archive).toBe(false);
    expect(entry.path).toBe('ggml-silero-v5.1.2.bin');
  });
});

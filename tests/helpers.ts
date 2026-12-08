import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SPEECH_MODELS_DIR } from '../src/config.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

export const TESTS_DIR = __dirname;
export const TEST_ASSETS_DIR = join(__dirname, 'assets');
// Synthetic clip: test pattern + GigaAM's Pushkin sample, safe to commit
export const TEST_MOV_NAME = 'sample';
export const TEST_MOV_FILE = join(TEST_ASSETS_DIR, `${TEST_MOV_NAME}.mov`);

// Whisper tests use the tiny model: `brfly pull whisper:tiny`, or point BRFLY_TEST_MODEL at any ggml .bin
const TEST_MODEL_CANDIDATES = [
  process.env.BRFLY_TEST_MODEL,
  join(SPEECH_MODELS_DIR, 'ggml-tiny.bin'),
  '/opt/homebrew/share/whisper-cpp/for-tests-ggml-tiny.bin',
].filter((p): p is string => Boolean(p));
export const TEST_MODEL_PATH =
  TEST_MODEL_CANDIDATES.find((p) => existsSync(p)) ?? TEST_MODEL_CANDIDATES[0];

// Tests that need system tools skip themselves when the tools are missing (e.g. on CI)
export const HAS_FFMPEG = Bun.which('ffmpeg') !== null && Bun.which('ffprobe') !== null;
export const HAS_WHISPER =
  HAS_FFMPEG && Bun.which('whisper-cli') !== null && existsSync(TEST_MODEL_PATH);

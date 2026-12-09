import { spawn } from 'node:child_process';
import { SPEECH_SAMPLE_RATE, VAD_MAX_SPEECH_SECONDS, VAD_MIN_SILENCE_SECONDS } from '../config.js';
import { pullModel } from '../models/modelStore.js';
import { getGigaamModelPaths, resolveModelName } from '../models/registry.js';
import type { GigaamModelPaths, GigaamRecognizer, ModelEntry, SpeechSegment } from '../types.js';

// Silero VAD consumes audio in fixed windows of this many samples
const VAD_WINDOW_SIZE = 512;
const VAD_BUFFER_SECONDS = 60;

/** Pulls the GigaAM model and Silero VAD on first use; notices go to stderr so stdout stays clean. */
export async function ensureGigaamModels(
  modelsDir: string,
  entry: ModelEntry = resolveModelName('gigaam'),
): Promise<GigaamModelPaths> {
  await pullModel(entry, modelsDir);
  return getGigaamModelPaths(modelsDir, entry);
}

/** Converts little-endian float32 PCM bytes to samples, returning leftover bytes that don't form a full sample. */
export function bytesToSamples(bytes: Uint8Array): { samples: Float32Array; rest: Uint8Array } {
  const usable = bytes.length - (bytes.length % 4);
  // Copy into a fresh, 4-byte aligned buffer
  const aligned = bytes.slice(0, usable);
  return {
    samples: new Float32Array(aligned.buffer, aligned.byteOffset, usable / 4),
    rest: bytes.slice(usable),
  };
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function concatSamples(a: Float32Array, b: Float32Array): Float32Array {
  if (a.length === 0) return b;
  const out = new Float32Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/**
 * Loads the GigaAM model once; every `transcribe` call reuses it with a fresh VAD.
 * Loading takes a second or two and ~0.5 GB, so a long-lived process (`brfly serve`)
 * keeps one recognizer instead of calling transcribeWithGigaam per file.
 */
export async function createGigaamRecognizer(
  paths: GigaamModelPaths,
  threads: number,
): Promise<GigaamRecognizer> {
  // Native addon is loaded lazily so the main pipeline never depends on it
  const { default: sherpa } = await import('sherpa-onnx-node');

  const recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: SPEECH_SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: paths.encoder, decoder: paths.decoder, joiner: paths.joiner },
      tokens: paths.tokens,
      modelType: 'nemo_transducer',
      numThreads: threads,
      debug: 0,
    },
  });

  async function* transcribe(inputFile: string): AsyncGenerator<SpeechSegment> {
    // The VAD keeps state between windows, so each file gets its own
    const vad = new sherpa.Vad(
      {
        sileroVad: {
          model: paths.vad,
          threshold: 0.5,
          minSilenceDuration: VAD_MIN_SILENCE_SECONDS,
          minSpeechDuration: 0.25,
          maxSpeechDuration: VAD_MAX_SPEECH_SECONDS,
          windowSize: VAD_WINDOW_SIZE,
        },
        sampleRate: SPEECH_SAMPLE_RATE,
        numThreads: 1,
        debug: 0,
      },
      VAD_BUFFER_SECONDS,
    );

    function* drain(): Generator<SpeechSegment> {
      while (!vad.isEmpty()) {
        const segment = vad.front(false);
        vad.pop();
        const stream = recognizer.createStream();
        stream.acceptWaveform({ samples: segment.samples, sampleRate: SPEECH_SAMPLE_RATE });
        recognizer.decode(stream);
        const text = recognizer.getResult(stream).text.trim();
        if (!text) continue;
        yield {
          start: segment.start / SPEECH_SAMPLE_RATE,
          end: (segment.start + segment.samples.length) / SPEECH_SAMPLE_RATE,
          text,
        };
      }
    }

    const ffmpeg = spawn(
      'ffmpeg',
      [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        inputFile,
        '-vn',
        '-ac',
        '1',
        '-ar',
        String(SPEECH_SAMPLE_RATE),
        '-f',
        'f32le',
        '-',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    let ffmpegError = '';
    ffmpeg.stderr.on('data', (chunk: Buffer) => {
      ffmpegError += chunk.toString();
    });
    const exited = new Promise<number | null>((resolve, reject) => {
      ffmpeg.on('error', reject);
      ffmpeg.on('close', resolve);
    });

    let byteRest: Uint8Array = new Uint8Array(0);
    let pending: Float32Array = new Float32Array(0);

    for await (const chunk of ffmpeg.stdout) {
      const { samples, rest } = bytesToSamples(concatBytes(byteRest, chunk as Uint8Array));
      byteRest = rest;
      pending = concatSamples(pending, samples);

      let offset = 0;
      while (pending.length - offset >= VAD_WINDOW_SIZE) {
        vad.acceptWaveform(pending.slice(offset, offset + VAD_WINDOW_SIZE));
        offset += VAD_WINDOW_SIZE;
      }
      pending = pending.slice(offset);
      yield* drain();
    }

    const code = await exited;
    if (code !== 0) {
      throw new Error(
        `ffmpeg failed to decode ${inputFile}: ${ffmpegError.trim() || `exit code ${code}`}`,
      );
    }

    if (pending.length > 0) {
      const tail = new Float32Array(VAD_WINDOW_SIZE);
      tail.set(pending);
      vad.acceptWaveform(tail);
    }
    vad.flush();
    yield* drain();
  }

  return { transcribe };
}

/**
 * Streams any ffmpeg-readable media through Silero VAD and GigaAM,
 * yielding recognized phrases as soon as each one is decoded.
 * Loads the model on every call; reuse createGigaamRecognizer for many files.
 */
export async function* transcribeWithGigaam(
  inputFile: string,
  paths: GigaamModelPaths,
  threads: number,
): AsyncGenerator<SpeechSegment> {
  const recognizer = await createGigaamRecognizer(paths, threads);
  yield* recognizer.transcribe(inputFile);
}

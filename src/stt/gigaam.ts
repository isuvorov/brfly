import { spawn } from 'node:child_process';
import {
  MAX_CARRY_SECONDS,
  MAX_SENTENCE_SECONDS,
  SPEECH_SAMPLE_RATE,
  VAD_MAX_SPEECH_SECONDS,
  VAD_MIN_SILENCE_SECONDS,
  VAD_THRESHOLD,
  WHOLE_FILE_MAX_SECONDS,
} from '../config.js';
import { pullModel } from '../models/modelStore.js';
import { getGigaamModelPaths, resolveModelName } from '../models/registry.js';
import type { GigaamModelPaths, GigaamRecognizer, ModelEntry, SpeechSegment } from '../types.js';
import { padSamples, SampleBuffer } from './sampleBuffer.js';
import { SentenceAssembler, type TimedToken, toTimedTokens } from './sentences.js';

// Silero VAD consumes audio in fixed windows of this many samples
const VAD_WINDOW_SIZE = 512;
const VAD_BUFFER_SECONDS = 60;
const VAD_PAD_BEFORE_SECONDS = 0.5;
const VAD_PAD_AFTER_SECONDS = 0.3;
// Raw audio kept for decoding: a piece, the carried tail before it, and slack
const AUDIO_KEEP_SECONDS = VAD_BUFFER_SECONDS;
// Shorter pieces get silence appended: the encoder aborts the process on too few frames
const MIN_DECODE_SAMPLES = SPEECH_SAMPLE_RATE / 2;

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

export function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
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
    featConfig: { sampleRate: SPEECH_SAMPLE_RATE, featureDim: paths.featureDim ?? 80 },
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
          threshold: VAD_THRESHOLD,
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

    // Raw audio stays around for a while: a phrase the VAD cut at its length limit is decoded
    // again together with the next piece, so no word is lost at the cut
    const audio = new SampleBuffer();
    const sr = SPEECH_SAMPLE_RATE;
    const sentences = new SentenceAssembler({
      maxCarrySeconds: MAX_CARRY_SECONDS,
      maxSentenceSeconds: MAX_SENTENCE_SECONDS,
    });

    function decode(from: number, to: number): TimedToken[] {
      const start = Math.round(from * sr);
      const samples = padSamples(audio.slice(start, Math.round(to * sr)), MIN_DECODE_SAMPLES);
      // No audio at all (an empty track): nothing to decode, and onnxruntime would abort on it
      if (samples.length === 0) return [];
      const stream = recognizer.createStream();
      stream.acceptWaveform({ samples, sampleRate: sr });
      recognizer.decode(stream);
      const result = recognizer.getResult(stream);
      return toTimedTokens(result.tokens ?? [], result.timestamps ?? [], start / sr);
    }

    function* drain(): Generator<SpeechSegment> {
      while (!vad.isEmpty()) {
        const segment = vad.front(false);
        vad.pop();
        const speechStart = segment.start / sr;
        const speechEnd = (segment.start + segment.samples.length) / sr;
        // Silero marks speech a bit late and ends it a bit early: the first and last words need the margin
        const next = sentences.begin(
          speechStart,
          Math.max(0, speechStart - VAD_PAD_BEFORE_SECONDS),
        );
        yield* next.emit;
        const to = speechEnd + VAD_PAD_AFTER_SECONDS;
        yield* sentences.push(decode(next.from, to), next.from, to, speechEnd);
      }
    }

    // A short file (a voice message) is decoded whole: the VAD would only lose its quiet words
    const wholeFileSamples = WHOLE_FILE_MAX_SECONDS * sr;
    const isShort = () => audio.start === 0 && audio.end <= wholeFileSamples;

    function* finish(): Generator<SpeechSegment> {
      if (isShort()) {
        const to = audio.end / sr;
        yield* sentences.push(decode(0, to), 0, to, to);
      } else {
        yield* drain();
      }
      yield* sentences.finish();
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
    // Samples not yet fed to the VAD (it takes fixed windows)
    let unread: Float32Array = new Float32Array(0);

    for await (const chunk of ffmpeg.stdout) {
      const { samples, rest } = bytesToSamples(concatBytes(byteRest, chunk as Uint8Array));
      byteRest = rest;
      audio.append(samples);
      audio.dropBefore(audio.end - AUDIO_KEEP_SECONDS * sr);
      unread = concatSamples(unread, samples);

      let offset = 0;
      while (unread.length - offset >= VAD_WINDOW_SIZE) {
        vad.acceptWaveform(unread.subarray(offset, offset + VAD_WINDOW_SIZE));
        offset += VAD_WINDOW_SIZE;
      }
      unread = unread.slice(offset);
      if (!isShort()) yield* drain();
    }

    const code = await exited;
    if (code !== 0) {
      throw new Error(
        `ffmpeg failed to decode ${inputFile}: ${ffmpegError.trim() || `exit code ${code}`}`,
      );
    }

    if (unread.length > 0) {
      const tail = new Float32Array(VAD_WINDOW_SIZE);
      tail.set(unread);
      audio.append(tail.slice(unread.length));
      vad.acceptWaveform(tail);
    }
    vad.flush();
    yield* finish();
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

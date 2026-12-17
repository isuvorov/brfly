import { spawn } from 'node:child_process';
import { SPEECH_SAMPLE_RATE } from '../config.js';
import { pullModel } from '../models/modelStore.js';
import { modelLocation, resolveModelName, SOUND_MODEL, SPEAKER_MODEL } from '../models/registry.js';
import type { AnalysisOptions, AnalysisResult, SpeechSegment } from '../types.js';
import { bytesToSamples, concatBytes } from './gigaam.js';
import { padSamples, SampleBuffer } from './sampleBuffer.js';
import { mergeSoundEvents, type WindowTags } from './soundEvents.js';
import {
  clusterVoices,
  type KnownVoice,
  labelSegments,
  nameSpeakers,
  type VoiceSample,
} from './speakers.js';

/**
 * Everything brfly learns from a recording besides the words: who speaks each sentence and
 * which non-speech sounds occur. A second ffmpeg pass over the file, streamed with a small
 * buffer, so twelve hours of audio never sit in memory. Cost on an M1 Max for 24 minutes:
 * ~1 s decoding, 5 s voice fingerprints, 2 s sound tags.
 */

export interface AnalyzerPaths {
  /** Speaker embedding model (.onnx) */
  speaker?: string;
  /** CED audio tagging model and its labels csv */
  sound?: { model: string; labels: string };
}

export interface AnalyzeOptions extends AnalysisOptions {
  /** Known voices to put names on the speakers */
  voices?: KnownVoice[];
}

export interface AudioAnalyzer {
  analyze(
    file: string,
    segments: SpeechSegment[],
    options: AnalyzeOptions,
  ): Promise<AnalysisResult>;
  /** One fingerprint per sentence (null when too short); what the voice library stores */
  fingerprints(file: string, segments: SpeechSegment[]): Promise<Array<Float32Array | null>>;
}

/** Shorter sentences carry too little voice for a fingerprint */
const MIN_FINGERPRINT_SECONDS = 0.5;
/** A long sentence is fingerprinted on its first stretch: enough voice, bounded cost */
const MAX_FINGERPRINT_SECONDS = 20;
const TAG_WINDOW_SECONDS = 5;
/** Windows overlap by half: an event is found wherever it falls, its edges within 2.5 s */
const TAG_HOP_SECONDS = 2.5;
const TAGS_PER_WINDOW = 5;

export async function ensureAnalyzerModels(
  modelsDir: string,
  options: AnalysisOptions,
): Promise<AnalyzerPaths> {
  const paths: AnalyzerPaths = {};
  if (options.speakers) {
    const entry = resolveModelName(SPEAKER_MODEL);
    await pullModel(entry, modelsDir);
    paths.speaker = modelLocation(entry, modelsDir);
  }
  if (options.events) {
    const entry = resolveModelName(SOUND_MODEL);
    await pullModel(entry, modelsDir);
    const dir = modelLocation(entry, modelsDir);
    paths.sound = { model: `${dir}/model.int8.onnx`, labels: `${dir}/class_labels_indices.csv` };
  }
  return paths;
}

/** Streams the file as 16 kHz mono float samples, chunk by chunk */
async function* decodeSamples(file: string): AsyncGenerator<Float32Array> {
  const ffmpeg = spawn(
    'ffmpeg',
    [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      file,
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
  let error = '';
  ffmpeg.stderr.on('data', (chunk: Buffer) => {
    error += chunk.toString();
  });
  const exited = new Promise<number | null>((resolve, reject) => {
    ffmpeg.on('error', reject);
    ffmpeg.on('close', resolve);
  });
  let rest: Uint8Array = new Uint8Array(0);
  for await (const chunk of ffmpeg.stdout) {
    const decoded = bytesToSamples(concatBytes(rest, chunk as Uint8Array));
    rest = decoded.rest;
    if (decoded.samples.length) yield decoded.samples;
  }
  const code = await exited;
  if (code !== 0)
    throw new Error(`ffmpeg failed to decode ${file}: ${error.trim() || `exit code ${code}`}`);
}

export async function createAudioAnalyzer(
  paths: AnalyzerPaths,
  threads: number,
): Promise<AudioAnalyzer> {
  const { default: sherpa } = await import('sherpa-onnx-node');
  const extractor = paths.speaker
    ? new sherpa.SpeakerEmbeddingExtractor({ model: paths.speaker, numThreads: threads })
    : undefined;
  const tagger = paths.sound
    ? new sherpa.AudioTagging({
        model: { ced: paths.sound.model, numThreads: threads },
        labels: paths.sound.labels,
      })
    : undefined;
  const sr = SPEECH_SAMPLE_RATE;

  function fingerprint(samples: Float32Array): Float32Array | null {
    if (!extractor || samples.length < MIN_FINGERPRINT_SECONDS * sr) return null;
    const stream = extractor.createStream();
    stream.acceptWaveform({ samples, sampleRate: sr });
    stream.inputFinished();
    if (!extractor.isReady(stream)) return null;
    // A copy: the native buffer is reused by the next call
    return Float32Array.from(extractor.compute(stream));
  }

  function tag(samples: Float32Array): WindowTags['tags'] {
    // A tail of a few samples would abort the process inside onnxruntime
    const input = padSamples(samples, sr / 2);
    if (!tagger || input.length === 0) return [];
    const stream = tagger.createStream();
    stream.acceptWaveform({ samples: input, sampleRate: sr });
    return tagger.compute(stream, TAGS_PER_WINDOW).map(({ name, prob }) => ({ name, prob }));
  }

  /** One pass: fingerprints for the segments (in time order) and tags for fixed windows */
  async function scan(
    file: string,
    segments: SpeechSegment[],
    want: { voices: boolean; sounds: boolean },
  ): Promise<{ vectors: Array<Float32Array | null>; windows: WindowTags[] }> {
    const order = segments.map((_, i) => i).sort((a, b) => segments[a].start - segments[b].start);
    const vectors: Array<Float32Array | null> = segments.map(() => null);
    const windows: WindowTags[] = [];
    const audio = new SampleBuffer();
    const window = TAG_WINDOW_SECONDS * sr;
    const hop = TAG_HOP_SECONDS * sr;
    let tagged = 0;
    let next = 0;
    let windowStart = 0;

    const span = (i: number) => {
      const s = segments[i];
      const from = Math.round(s.start * sr);
      return { from, to: Math.min(Math.round(s.end * sr), from + MAX_FINGERPRINT_SECONDS * sr) };
    };
    const drain = (final: boolean) => {
      while (want.voices && next < order.length && (final || span(order[next]).to <= audio.end)) {
        const { from, to } = span(order[next]);
        vectors[order[next]] = fingerprint(audio.slice(from, to));
        next += 1;
      }
      while (want.sounds && windowStart + window <= audio.end) {
        windows.push({
          start: windowStart / sr,
          end: (windowStart + window) / sr,
          tags: tag(audio.slice(windowStart, windowStart + window)),
        });
        tagged = windowStart + window;
        windowStart += hop;
      }
      // The tail shorter than a window, once
      if (want.sounds && final && tagged < audio.end) {
        const from = Math.max(0, audio.end - window, windowStart);
        windows.push({
          start: from / sr,
          end: audio.end / sr,
          tags: tag(audio.slice(from, audio.end)),
        });
        tagged = audio.end;
      }
      const keepFrom = Math.min(
        want.voices && next < order.length ? span(order[next]).from : audio.end,
        want.sounds ? windowStart : audio.end,
      );
      audio.dropBefore(keepFrom);
    };

    for await (const samples of decodeSamples(file)) {
      audio.append(samples);
      drain(false);
    }
    drain(true);
    return { vectors, windows };
  }

  return {
    async analyze(file, segments, options) {
      const voices = Boolean(options.speakers) && Boolean(extractor) && segments.length > 0;
      const sounds = Boolean(options.events) && Boolean(tagger);
      if (!voices && !sounds) return { segments, speakers: [], events: [] };
      const { vectors, windows } = await scan(file, segments, { voices, sounds });

      let result: Pick<AnalysisResult, 'segments' | 'speakers'> = { segments, speakers: [] };
      if (voices) {
        const samples: VoiceSample[] = segments.map((s, i) => ({
          vector: vectors[i],
          seconds: s.end - s.start,
        }));
        const clustering = clusterVoices(samples, {
          speakers: typeof options.speakers === 'number' ? options.speakers : undefined,
        });
        const names = nameSpeakers(clustering.centroids, options.voices ?? []);
        result = labelSegments(segments, clustering, names);
      }
      return { ...result, events: sounds ? mergeSoundEvents(windows) : [] };
    },
    async fingerprints(file, segments) {
      return (await scan(file, segments, { voices: true, sounds: false })).vectors;
    },
  };
}

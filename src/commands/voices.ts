import { existsSync } from 'node:fs';
import yargs from 'yargs';
import { SPEECH_MODELS_DIR, VOICES_COMMAND } from '../config.js';
import { DEFAULT_SPEECH_MODEL, resolveModelName } from '../models/registry.js';
import { createAudioAnalyzer, ensureAnalyzerModels } from '../stt/audioAnalysis.js';
import { formatClock } from '../stt/format.js';
import { ensureGigaamModels, transcribeWithGigaam } from '../stt/gigaam.js';
import { clusterVoices, labelSegments, nameSpeakers } from '../stt/speakers.js';
import {
  addVoice,
  loadVoices,
  removeVoice,
  saveVoices,
  type VoiceLibrary,
  voicesFile,
} from '../stt/voices.js';
import type { SpeechSegment } from '../types.js';
import { DEFAULT_THREADS } from './quickText.js';

/** `brfly voices …` — an existing path named `voices` keeps the batch mode */
export function isVoicesCommand(args: string[]): boolean {
  return args[0] === VOICES_COMMAND && !existsSync(args[0]);
}

export interface VoicesArgs {
  action: 'list' | 'add' | 'rm';
  name?: string;
  files: string[];
  speaker?: string;
  model: string;
  threads: number;
  modelsDir: string;
}

export function parseVoicesArgs(args: string[]): VoicesArgs {
  const argv = yargs(args.slice(1))
    .scriptName('brfly voices')
    .usage(
      `$0 [list|add|rm] …

The voice library: transcripts say the name instead of S1/S2 for voices brfly knows.

  brfly voices                                  known voices
  brfly voices add Игорь call.mp3 --speaker S1  the voice that was S1 in "brfly t call.mp3"
  brfly voices add Игорь voice.ogg              a recording with one voice
  brfly voices rm Игорь

More recordings of one person make the voice steadier: "add" again with the same name.`,
    )
    .option('speaker', {
      alias: 's',
      type: 'string',
      description: 'add: which voice of the recording, as "brfly t" labeled it (S1, S2…)',
    })
    .option('model', { alias: 'm', type: 'string', default: DEFAULT_SPEECH_MODEL })
    .option('threads', { alias: 't', type: 'number', default: DEFAULT_THREADS })
    .option('models-dir', { type: 'string', default: SPEECH_MODELS_DIR })
    .help()
    .alias('help', 'h')
    .version(false)
    .strictOptions()
    .fail((message, error) => {
      throw error ?? new Error(message);
    })
    .parseSync();
  const [action = 'list', name, ...files] = argv._.map(String);
  if (!['list', 'ls', 'add', 'rm'].includes(action)) {
    throw new Error(`Unknown voices action "${action}". Known: list, add, rm`);
  }
  if ((action === 'add' || action === 'rm') && !name)
    throw new Error(`voices ${action}: name the voice`);
  if (action === 'add' && files.length === 0)
    throw new Error('voices add: give a recording of the voice');
  return {
    action: action === 'ls' ? 'list' : (action as VoicesArgs['action']),
    name,
    files,
    speaker: argv.speaker,
    model: argv.model,
    threads: argv.threads,
    modelsDir: argv.modelsDir,
  };
}

export function formatVoices(library: VoiceLibrary, file: string): string {
  if (library.voices.length === 0) {
    return `No voices yet (${file}).\nAdd one: brfly voices add <name> <recording> [--speaker S1]\n`;
  }
  const width = Math.max(4, ...library.voices.map((v) => v.name.length));
  const lines = [`${'NAME'.padEnd(width)}  SPEECH  UPDATED`];
  for (const voice of library.voices) {
    lines.push(
      `${voice.name.padEnd(width)}  ${formatClock(voice.seconds).padStart(6)}  ${voice.updated.slice(0, 10)}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/** The voice to take from one recording: the asked-for label, or the only one there is */
async function voiceFromRecording(
  file: string,
  opts: VoicesArgs,
  library: VoiceLibrary,
): Promise<{ vector: number[]; seconds: number }> {
  const entry = resolveModelName(opts.model);
  const paths = await ensureGigaamModels(opts.modelsDir, entry);
  const segments: SpeechSegment[] = [];
  for await (const segment of transcribeWithGigaam(file, paths, opts.threads))
    segments.push(segment);
  if (segments.length === 0) throw new Error(`No speech in ${file}`);

  const analyzer = await createAudioAnalyzer(
    await ensureAnalyzerModels(opts.modelsDir, { speakers: true }),
    opts.threads,
  );
  const vectors = await analyzer.fingerprints(file, segments);
  // Exactly what `brfly t` does, so the labels are the ones the user saw
  const clustering = clusterVoices(
    segments.map((s, i) => ({ vector: vectors[i], seconds: s.end - s.start })),
  );
  const names = nameSpeakers(clustering.centroids, library.voices);
  const { speakers, segments: labeled } = labelSegments(segments, clustering, names);
  if (clustering.centroids.length === 0) throw new Error(`${file}: too little speech for a voice`);

  let k = 0;
  if (opts.speaker) {
    k = speakers.findIndex((s) => s.label.toLowerCase() === opts.speaker?.toLowerCase());
    if (k < 0) {
      throw new Error(
        `${file} has no speaker "${opts.speaker}"; it has ${speakers.map((s) => s.label).join(', ')}`,
      );
    }
  } else if (clustering.centroids.length > 1) {
    const sample = (label: string) =>
      labeled.find((s) => s.speaker === label)?.text.slice(0, 60) ?? '';
    throw new Error(
      `${file} has ${speakers.length} voices — pick one with --speaker:\n${speakers
        .map((s) => `  ${s.label} (${formatClock(s.seconds)}): ${sample(s.label)}`)
        .join('\n')}`,
    );
  }
  return { vector: clustering.centroids[k], seconds: clustering.seconds[k] };
}

export async function runVoicesCommand(args: string[]): Promise<void> {
  const opts = parseVoicesArgs(args);
  const file = voicesFile();
  let library = await loadVoices(file);
  if (opts.action === 'list') {
    process.stdout.write(formatVoices(library, file));
    return;
  }
  const name = opts.name as string;
  if (opts.action === 'rm') {
    await saveVoices(removeVoice(library, name), file);
    process.stderr.write(`brfly: removed ${name}\n`);
    return;
  }
  for (const recording of opts.files) {
    if (!existsSync(recording)) throw new Error(`File not found: ${recording}`);
    const { vector, seconds } = await voiceFromRecording(recording, opts, library);
    library = addVoice(library, name, vector, seconds);
    process.stderr.write(`brfly: ${name} ← ${formatClock(seconds)} of speech from ${recording}\n`);
  }
  await saveVoices(library, file);
  process.stdout.write(formatVoices(library, file));
}

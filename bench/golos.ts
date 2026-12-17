// Golos (SberDevices) test sets, read straight from the Hugging Face parquet mirror
// and cached as WAV files plus a manifest. crowd = read phone speech, farfield = smart-speaker mic.
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { asyncBufferFromUrl, parquetReadObjects } from 'hyparquet';

export const GOLOS_SUBSETS = {
  crowd: 'bond005/sberdevices_golos_10h_crowd',
  farfield: 'bond005/sberdevices_golos_100h_farfield',
} as const;
export type GolosSubset = keyof typeof GOLOS_SUBSETS;

export interface Utterance {
  id: string;
  file: string;
  ref: string;
  seconds: number;
}

/** Seconds of a 16-bit PCM WAV, from its header */
function wavSeconds(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const byteRate = view.getUint32(28, true);
  return byteRate > 0 ? (bytes.byteLength - 44) / byteRate : 0;
}

/** The first `limit` utterances of the subset's test split (always the same ones) */
export async function ensureGolos(
  subset: GolosSubset,
  limit: number,
  cacheDir: string,
  notify: (message: string) => void = () => {},
): Promise<Utterance[]> {
  const dir = join(cacheDir, `golos-${subset}`);
  const manifestFile = join(dir, 'manifest.json');
  if (existsSync(manifestFile)) {
    const cached = JSON.parse(await readFile(manifestFile, 'utf-8')) as {
      limit: number;
      utterances: Utterance[];
    };
    if (cached.limit >= limit) return cached.utterances.filter((u) => Number(u.id) < limit);
  }

  notify(`bench: fetching ${limit} utterances of Golos ${subset} → ${dir}`);
  await mkdir(dir, { recursive: true });
  const url = `https://huggingface.co/api/datasets/${GOLOS_SUBSETS[subset]}/parquet/default/test/0.parquet`;
  const file = await asyncBufferFromUrl({ url });
  const rows = (await parquetReadObjects({
    file,
    rowStart: 0,
    rowEnd: limit,
    utf8: false,
  })) as Array<{
    audio: { bytes: Uint8Array };
    transcription: Uint8Array | string | null;
  }>;
  const decoder = new TextDecoder();
  const utterances: Utterance[] = [];
  for (const [i, row] of rows.entries()) {
    const id = String(i).padStart(5, '0');
    const wav = join(dir, `${id}.wav`);
    await writeFile(wav, row.audio.bytes);
    const raw = row.transcription;
    const ref =
      typeof raw === 'string' ? raw : raw instanceof Uint8Array ? decoder.decode(raw) : '';
    // A few rows have no transcription: nothing to score against
    if (!ref.trim()) continue;
    utterances.push({ id, file: wav, ref, seconds: wavSeconds(row.audio.bytes) });
  }
  await writeFile(manifestFile, JSON.stringify({ limit, utterances }, null, 2));
  return utterances;
}

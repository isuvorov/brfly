import type { SpeakerSummary, SpeechSegment } from '../types.js';

/**
 * Who speaks when — from one voice fingerprint (speaker embedding) per recognized sentence.
 * Pure: the fingerprints come from audioAnalysis.ts. Clustering whole sentences, not pyannote's
 * sliding windows, ties every speaker change to a sentence boundary and costs a few seconds per
 * hour of audio (measured: 5 s for 24 min on an M1 Max, against 80 s for pyannote).
 */

export type Vector = ArrayLike<number>;

export interface VoiceSample {
  /** null when the sentence was too short to fingerprint */
  vector: Vector | null;
  seconds: number;
}

export interface ClusterOptions {
  /** Merge clusters while their centroids are at least this similar (cosine) */
  threshold?: number;
  /** Exactly this many speakers instead of finding out */
  speakers?: number;
  /** Only sentences this long found clusters; shorter ones are assigned afterwards */
  minSeedSeconds?: number;
  /** A small cluster this similar to a main voice is that voice, not a new person */
  foldSimilarity?: number;
}

export interface Clustering {
  /** Speaker index per sample, in order of first appearance; -1 for no fingerprint */
  labels: number[];
  centroids: number[][];
  seconds: number[];
}

// Tuned on a 24-minute Russian meeting (3 people, one of them with three short replies):
// 0.3–0.6 all give the same two main voices; the third survives as a small, dissimilar cluster.
export const SPEAKER_THRESHOLD = 0.5;
export const FOLD_SIMILARITY = 0.6;
export const MIN_SEED_SECONDS = 1.5;
/** A voice gets a name from the library at this similarity or above */
export const NAME_SIMILARITY = 0.5;
/** Agglomerative clustering is cubic: seeds are first grouped within windows of this many */
const WINDOW = 150;

export function normalize(v: Vector): number[] {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  return Array.from(v, (x) => x / n);
}

export function cosine(a: Vector, b: Vector): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

interface Cluster {
  ids: number[];
  /** Duration-weighted sum of normalized vectors */
  sum: number[];
  seconds: number;
}

const centroid = (c: Cluster) => normalize(c.sum);

/** Average-linkage-ish (by weighted centroid) agglomeration until `stop` says enough */
function agglomerate(
  clusters: Cluster[],
  stop: (best: number, count: number) => boolean,
): Cluster[] {
  const out = [...clusters];
  const cents = out.map(centroid);
  while (out.length > 1) {
    let best = -2;
    let bi = -1;
    let bj = -1;
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const s = cosine(cents[i], cents[j]);
        if (s > best) {
          best = s;
          bi = i;
          bj = j;
        }
      }
    }
    if (stop(best, out.length)) break;
    const a = out[bi];
    const b = out[bj];
    out[bi] = {
      ids: [...a.ids, ...b.ids],
      sum: a.sum.map((x, k) => x + b.sum[k]),
      seconds: a.seconds + b.seconds,
    };
    cents[bi] = centroid(out[bi]);
    out.splice(bj, 1);
    cents.splice(bj, 1);
  }
  return out;
}

export function clusterVoices(samples: VoiceSample[], options: ClusterOptions = {}): Clustering {
  const threshold = options.threshold ?? SPEAKER_THRESHOLD;
  const fold = options.foldSimilarity ?? FOLD_SIMILARITY;
  const minSeed = options.minSeedSeconds ?? MIN_SEED_SECONDS;
  const vectors = samples.map((s) => (s.vector ? normalize(s.vector) : null));
  const single = (i: number): Cluster => ({
    ids: [i],
    sum: (vectors[i] as number[]).map((x) => x * Math.max(samples[i].seconds, 0.1)),
    seconds: samples[i].seconds,
  });

  let seeds = vectors.flatMap((v, i) => (v && samples[i].seconds >= minSeed ? [i] : []));
  if (seeds.length === 0) seeds = vectors.flatMap((v, i) => (v ? [i] : []));
  if (seeds.length === 0) return { labels: samples.map(() => -1), centroids: [], seconds: [] };

  // Stage 1: tight groups within windows keep long recordings fast. Stage 2: across the recording
  const tight = Math.max(threshold, 0.7);
  const groups: Cluster[] = [];
  for (let i = 0; i < seeds.length; i += WINDOW) {
    const window = seeds.slice(i, i + WINDOW).map(single);
    groups.push(...agglomerate(window, (best) => best < tight));
  }
  const fixed = options.speakers && options.speakers > 0 ? options.speakers : undefined;
  let clusters = agglomerate(groups, (best, count) =>
    fixed ? count <= fixed : best < threshold,
  ).sort((a, b) => b.seconds - a.seconds);

  if (!fixed) {
    // Main voices hold at least 3% of the speech (up to 30 s). A smaller cluster is a person of
    // its own only when it has several sentences and sounds like nobody else; otherwise its
    // sentences go to the nearest main voice ("угу" in a different tone is still the same person)
    const total = clusters.reduce((a, c) => a + c.seconds, 0);
    const mainSeconds = Math.min(30, total * 0.03);
    const main = clusters.filter((c, i) => i === 0 || c.seconds >= mainSeconds);
    const mainCents = main.map(centroid);
    const minor = clusters.filter(
      (c) =>
        !main.includes(c) &&
        c.ids.length >= 2 &&
        Math.max(...mainCents.map((m) => cosine(centroid(c), m))) < fold,
    );
    clusters = [...main, ...minor];
  }

  const cents = clusters.map(centroid);
  const raw = vectors.map((v) => {
    if (!v) return -1;
    let best = -2;
    let k = 0;
    cents.forEach((c, i) => {
      const s = cosine(v, c);
      if (s > best) {
        best = s;
        k = i;
      }
    });
    return k;
  });

  // Number speakers by first appearance: S1 is whoever talks first
  const order: number[] = [];
  for (const k of raw) if (k >= 0 && !order.includes(k)) order.push(k);
  const remap = new Map(order.map((k, i) => [k, i]));
  const labels = raw.map((k) => (k >= 0 ? (remap.get(k) as number) : -1));
  const seconds = order.map(() => 0);
  labels.forEach((k, i) => {
    if (k >= 0) seconds[k] += samples[i].seconds;
  });
  return { labels, centroids: order.map((k) => cents[k]), seconds };
}

export interface KnownVoice {
  name: string;
  vector: Vector;
}

/** Names from the voice library, each name to at most one speaker, best matches first */
export function nameSpeakers(
  centroids: number[][],
  voices: KnownVoice[],
  threshold = NAME_SIMILARITY,
): Array<{ name: string; similarity: number } | undefined> {
  const pairs: Array<{ k: number; name: string; similarity: number }> = [];
  centroids.forEach((c, k) => {
    for (const voice of voices) {
      const similarity = cosine(c, normalize(voice.vector));
      if (similarity >= threshold) pairs.push({ k, name: voice.name, similarity });
    }
  });
  pairs.sort((a, b) => b.similarity - a.similarity);
  const result: Array<{ name: string; similarity: number } | undefined> = centroids.map(
    () => undefined,
  );
  const used = new Set<string>();
  for (const pair of pairs) {
    if (result[pair.k] || used.has(pair.name)) continue;
    result[pair.k] = { name: pair.name, similarity: Number(pair.similarity.toFixed(3)) };
    used.add(pair.name);
  }
  return result;
}

/**
 * Speaker labels on the segments. One unnamed voice gets no label at all: a voice message
 * reads the same as before. A sentence without a fingerprint takes its neighbour's speaker.
 */
export function labelSegments(
  segments: SpeechSegment[],
  clustering: Clustering,
  names: Array<{ name: string; similarity: number } | undefined> = [],
): { segments: SpeechSegment[]; speakers: SpeakerSummary[] } {
  const speakers: SpeakerSummary[] = clustering.centroids.map((_, k) => ({
    label: names[k]?.name ?? `S${k + 1}`,
    seconds: Number(clustering.seconds[k].toFixed(1)),
    ...(names[k] ? { name: names[k]?.name, similarity: names[k]?.similarity } : {}),
  }));
  if (speakers.length === 0 || (speakers.length === 1 && !speakers[0].name)) {
    return { segments: segments.map(({ speaker: _, ...s }) => s), speakers };
  }
  let last = clustering.labels.find((k) => k >= 0) ?? 0;
  const labeled = segments.map((segment, i) => {
    const k = clustering.labels[i] >= 0 ? clustering.labels[i] : last;
    last = k;
    return { ...segment, speaker: speakers[k].label };
  });
  return { segments: labeled, speakers };
}

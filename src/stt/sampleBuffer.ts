/**
 * The recent stretch of a long PCM stream, addressed by absolute sample index.
 * Chunks are kept as they arrive (no copying on append) and dropped once nothing needs them,
 * so an hour of audio never sits in memory at once.
 */
export class SampleBuffer {
  private chunks: Float32Array[] = [];
  /** Absolute index of the first sample still held */
  private first = 0;
  private total = 0;

  /** Absolute index one past the last sample appended */
  get end(): number {
    return this.total;
  }

  get start(): number {
    return this.first;
  }

  append(samples: Float32Array): void {
    if (samples.length === 0) return;
    this.chunks.push(samples);
    this.total += samples.length;
  }

  /** Samples [from, to), clamped to what is held */
  slice(from: number, to: number): Float32Array {
    const a = Math.max(from, this.first);
    const b = Math.min(to, this.total);
    const out = new Float32Array(Math.max(0, b - a));
    let pos = this.first;
    for (const chunk of this.chunks) {
      const chunkEnd = pos + chunk.length;
      if (chunkEnd > a && pos < b) {
        const s = Math.max(a, pos);
        const e = Math.min(b, chunkEnd);
        out.set(chunk.subarray(s - pos, e - pos), s - a);
      }
      pos = chunkEnd;
      if (pos >= b) break;
    }
    return out;
  }

  /** Forgets whole chunks that end before `index` */
  dropBefore(index: number): void {
    while (this.chunks.length > 0 && this.first + this.chunks[0].length <= index) {
      this.first += this.chunks[0].length;
      this.chunks.shift();
    }
  }
}

/**
 * Samples a native model may be given: empty stays empty (the caller skips it), anything shorter
 * than `min` gets silence appended. onnxruntime aborts the whole process — no JS exception, no
 * catch — on an input too short for the encoder (GigaAM dies below ~100 samples), so nothing
 * shorter ever reaches it.
 */
export function padSamples(samples: Float32Array, min: number): Float32Array {
  if (samples.length === 0 || samples.length >= min) return samples;
  const out = new Float32Array(min);
  out.set(samples);
  return out;
}

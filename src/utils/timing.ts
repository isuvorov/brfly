import type { TimingSummary } from '../types.js';

export class TimingTracker {
  private totalStart = Date.now();
  private ffmpegSeconds = 0;
  private whisperSeconds = 0;
  private ollamaSeconds = 0;
  private filesProcessed = 0;

  addFfmpeg(seconds: number): void {
    this.ffmpegSeconds += seconds;
  }

  addWhisper(seconds: number): void {
    this.whisperSeconds += seconds;
  }

  addOllama(seconds: number): void {
    this.ollamaSeconds += seconds;
  }

  incrementFiles(): void {
    this.filesProcessed++;
  }

  getSummary(rawFiles: number, model: string): TimingSummary {
    return {
      rawFiles,
      filesProcessed: this.filesProcessed,
      model,
      ffmpegSeconds: this.ffmpegSeconds,
      whisperSeconds: this.whisperSeconds,
      ollamaSeconds: this.ollamaSeconds,
      totalSeconds: Math.floor((Date.now() - this.totalStart) / 1000),
    };
  }
}

export function elapsedSeconds(startMs: number): number {
  return Math.floor((Date.now() - startMs) / 1000);
}

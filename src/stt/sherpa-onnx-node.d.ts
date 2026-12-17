// Minimal typings for the parts of sherpa-onnx-node used by brfly (the package ships JS only)
declare module 'sherpa-onnx-node' {
  export interface Waveform {
    samples: Float32Array;
    sampleRate: number;
  }

  export interface OfflineRecognizerResult {
    text: string;
    tokens: string[];
    timestamps: number[];
  }

  export class OfflineStream {
    acceptWaveform(wave: Waveform): void;
  }

  export class OfflineRecognizer {
    constructor(config: Record<string, unknown>);
    createStream(): OfflineStream;
    decode(stream: OfflineStream): void;
    getResult(stream: OfflineStream): OfflineRecognizerResult;
  }

  export interface VadSegment {
    start: number;
    samples: Float32Array;
  }

  export class Vad {
    constructor(config: Record<string, unknown>, bufferSizeInSeconds: number);
    acceptWaveform(samples: Float32Array): void;
    isEmpty(): boolean;
    front(enableExternalBuffer?: boolean): VadSegment;
    pop(): void;
    flush(): void;
  }

  export class OnlineStream {
    acceptWaveform(wave: Waveform): void;
    inputFinished(): void;
  }

  export class SpeakerEmbeddingExtractor {
    constructor(config: { model: string; numThreads?: number; debug?: number });
    readonly dim: number;
    createStream(): OnlineStream;
    isReady(stream: OnlineStream): boolean;
    compute(stream: OnlineStream, enableExternalBuffer?: boolean): Float32Array;
  }

  export interface AudioEvent {
    name: string;
    prob: number;
    index: number;
  }

  export class AudioTagging {
    constructor(config: { model: { ced: string; numThreads?: number }; labels: string });
    createStream(): OfflineStream;
    compute(stream: OfflineStream, topK?: number): AudioEvent[];
  }

  const sherpa: {
    OfflineRecognizer: typeof OfflineRecognizer;
    Vad: typeof Vad;
    SpeakerEmbeddingExtractor: typeof SpeakerEmbeddingExtractor;
    AudioTagging: typeof AudioTagging;
  };
  export default sherpa;
}

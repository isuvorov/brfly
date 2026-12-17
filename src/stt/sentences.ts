import type { SpeechSegment } from '../types.js';

/** A recognized token at its absolute time in the file, seconds */
export interface TimedToken {
  text: string;
  time: number;
}

// Sentence-final punctuation; closing quotes/brackets right after it stay with the sentence
const SENTENCE_END = /[.!?…]$/;
const CLOSING = /^[»"')\]]+$/;
// Token timestamps mark where a token starts; a word sounds a little longer than its last token
const TOKEN_TAIL_SECONDS = 0.3;
// Pieces closer than this were split by the VAD length limit, not by a real pause…
const CUT_GAP_SECONDS = 0.5;
// …and an unfinished sentence is continued across a pause up to this long
const UNFINISHED_JOIN_GAP_SECONDS = 1.5;
// Audio before the first token kept when a tail is decoded again
const CARRY_LEAD_SECONDS = 0.3;

/** Pairs recognizer tokens with their timestamps, shifted from the decoded chunk to the file */
export function toTimedTokens(
  tokens: readonly string[],
  timestamps: readonly number[],
  offsetSeconds: number,
): TimedToken[] {
  const count = Math.min(tokens.length, timestamps.length);
  const out: TimedToken[] = [];
  for (let i = 0; i < count; i++)
    out.push({ text: tokens[i], time: offsetSeconds + timestamps[i] });
  return out;
}

function isPunctuation(text: string): boolean {
  return !/[\p{L}\p{N}]/u.test(text);
}

function isWordStart(token: TimedToken): boolean {
  return /^\s/.test(token.text) && !isPunctuation(token.text);
}

/** Token indices where a new sentence starts (always includes 0 for non-empty input) */
export function sentenceStarts(tokens: readonly TimedToken[]): number[] {
  if (tokens.length === 0) return [];
  const starts = [0];
  for (let i = 0; i < tokens.length - 1; i++) {
    if (!SENTENCE_END.test(tokens[i].text.trim())) continue;
    let next = i + 1;
    while (next < tokens.length && CLOSING.test(tokens[next].text.trim())) next++;
    if (next < tokens.length && next !== starts[starts.length - 1]) starts.push(next);
    i = next - 1;
  }
  return starts;
}

/** Whether the tokens end with a finished sentence (closing quotes after the mark are fine) */
export function endsSentence(tokens: readonly TimedToken[]): boolean {
  for (let i = tokens.length - 1; i >= 0; i--) {
    const text = tokens[i].text.trim();
    if (CLOSING.test(text)) continue;
    return SENTENCE_END.test(text);
  }
  return false;
}

function lastSpokenTime(tokens: readonly TimedToken[]): number {
  for (let i = tokens.length - 1; i >= 0; i--) {
    if (!isPunctuation(tokens[i].text)) return tokens[i].time;
  }
  return tokens[tokens.length - 1].time;
}

/**
 * Cuts tokens into sentences timed by their tokens.
 * `bounds` is the stretch of audio they came from: no sentence starts before or ends after it.
 */
export function tokensToSentences(
  tokens: readonly TimedToken[],
  bounds: { start: number; end: number },
): SpeechSegment[] {
  const starts = sentenceStarts(tokens);
  const segments: SpeechSegment[] = [];
  for (const [k, from] of starts.entries()) {
    const to = starts[k + 1] ?? tokens.length;
    const part = tokens.slice(from, to);
    const text = part
      .map((t) => t.text)
      .join('')
      .trim();
    if (!text) continue;
    const nextStart = to < tokens.length ? tokens[to].time : bounds.end;
    const start = Math.max(bounds.start, part[0].time);
    const end = Math.max(
      start,
      Math.min(nextStart, bounds.end, lastSpokenTime(part) + TOKEN_TAIL_SECONDS),
    );
    segments.push({ start, end, text });
  }
  return segments;
}

/**
 * Where to split a decoded chunk so its unfinished end can be decoded again with the next chunk:
 * the start of the last sentence, or — when that sentence is longer than maxCarrySeconds —
 * the last word start within that limit, so the carried audio stays short.
 * Returns tokens.length when there is nothing to carry.
 */
export function carrySplitIndex(
  tokens: readonly TimedToken[],
  chunkEnd: number,
  maxCarrySeconds: number,
): number {
  if (tokens.length === 0) return 0;
  const starts = sentenceStarts(tokens);
  const lastSentence = starts[starts.length - 1];
  if (chunkEnd - tokens[lastSentence].time <= maxCarrySeconds) return lastSentence;
  for (let i = lastSentence + 1; i < tokens.length; i++) {
    if (chunkEnd - tokens[i].time <= maxCarrySeconds && isWordStart(tokens[i])) return i;
  }
  return tokens.length;
}

/** Where the carried audio starts: a little before its first token, not reaching into the previous one */
export function carryStartTime(
  tokens: readonly TimedToken[],
  split: number,
  floor: number,
): number {
  const first = tokens[split].time;
  const prev = split > 0 ? tokens[split - 1].time : floor;
  return Math.max(floor, prev + (first - prev) / 2, first - CARRY_LEAD_SECONDS);
}

/**
 * Whether the held-back tail is decoded again together with the next VAD piece:
 * always when the VAD cut speech at its length limit, and across a short pause
 * when the tail is an unfinished sentence (the model then punctuates it as one).
 */
export function shouldJoin(tail: readonly TimedToken[], gapSeconds: number): boolean {
  if (gapSeconds <= CUT_GAP_SECONDS) return true;
  return gapSeconds <= UNFINISHED_JOIN_GAP_SECONDS && !endsSentence(tail);
}

export interface SentenceAssemblerOptions {
  /** Longest audio decoded a second time when a sentence continues into the next piece */
  maxCarrySeconds: number;
  /** A sentence that keeps growing (no punctuation) is printed once it is this long */
  maxSentenceSeconds: number;
}

/**
 * Turns decoded VAD pieces into whole sentences. The model is pure input here:
 * the caller decodes audio and reports tokens, the assembler says what to print
 * and where the next decode should start.
 *
 * The last sentence of every piece is held back. If the next piece continues it
 * (see shouldJoin), that sentence's audio is decoded again together with the next piece,
 * so a phrase cut by the VAD comes out whole, with the words at the cut intact.
 * A long sentence keeps its beginning as finished tokens and only re-decodes its end.
 */
export class SentenceAssembler {
  /** Finished tokens of the held-back sentence, not decoded again */
  private prefix: TimedToken[] = [];
  /** Tokens of the held-back sentence's end, replaced by the next decode on a join */
  private tail: TimedToken[] = [];
  private tailFrom = 0;
  private decodedTo = 0;
  private speechEnd = 0;
  /** Prefix taken into the next decode after a join */
  private carried: TimedToken[] = [];

  constructor(private readonly opts: SentenceAssemblerOptions) {}

  /**
   * Called for each VAD piece before decoding it. `padFrom` is where decoding would start
   * on its own. Returns where to start decoding and sentences that are final now.
   */
  begin(speechStart: number, padFrom: number): { from: number; emit: SpeechSegment[] } {
    const from = Math.max(padFrom, this.decodedTo);
    const held = [...this.prefix, ...this.tail];
    if (held.length === 0) return { from, emit: [] };
    if (this.tail.length > 0 && shouldJoin(held, speechStart - this.speechEnd)) {
      this.carried = this.prefix;
      const tailFrom = this.tailFrom;
      this.clear();
      return { from: tailFrom, emit: [] };
    }
    const emit = tokensToSentences(held, { start: 0, end: this.decodedTo });
    this.clear();
    return { from, emit };
  }

  /** Called with the tokens decoded from [from, to); `speechEnd` is where the VAD saw speech end */
  push(
    tokens: readonly TimedToken[],
    from: number,
    to: number,
    speechEnd: number,
  ): SpeechSegment[] {
    const all = [...this.carried, ...tokens];
    this.carried = [];
    this.decodedTo = to;
    this.speechEnd = speechEnd;
    if (all.length === 0) return [];

    const starts = sentenceStarts(all);
    const lastStart = starts[starts.length - 1];
    const last = all.slice(lastStart);
    const emit = tokensToSentences(all.slice(0, lastStart), { start: 0, end: last[0].time });

    // Only tokens from this decode can be decoded again
    const firstNew = Math.max(0, all.length - tokens.length - lastStart);
    const split = Math.max(firstNew, carrySplitIndex(last, to, this.opts.maxCarrySeconds));
    if (split >= last.length) {
      emit.push(...tokensToSentences(last, { start: 0, end: to }));
      return emit;
    }
    this.prefix = last.slice(0, split);
    this.tail = last.slice(split);
    this.tailFrom = carryStartTime(last, split, from);
    if (this.prefix.length > 0 && to - this.prefix[0].time > this.opts.maxSentenceSeconds) {
      emit.push(...tokensToSentences(this.prefix, { start: 0, end: this.tail[0].time }));
      this.prefix = [];
    }
    return emit;
  }

  /** Everything still held, at the end of the input */
  finish(): SpeechSegment[] {
    const emit = tokensToSentences([...this.prefix, ...this.tail], {
      start: 0,
      end: this.decodedTo,
    });
    this.clear();
    return emit;
  }

  private clear(): void {
    this.prefix = [];
    this.tail = [];
  }
}

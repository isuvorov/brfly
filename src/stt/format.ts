import { PARAGRAPH_PAUSE_SECONDS, SENTENCE_PARAGRAPH_PAUSE_SECONDS } from '../config.js';
import type { SpeechSegment } from '../types.js';

function formatTime(seconds: number, fractionSeparator: string): string {
  const ms = Math.round(seconds * 1000);
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}${fractionSeparator}${pad(ms % 1000, 3)}`;
}

export function formatSrtTime(seconds: number): string {
  return formatTime(seconds, ',');
}

export function formatVttTime(seconds: number): string {
  return formatTime(seconds, '.');
}

export function formatSrtBlock(index: number, segment: SpeechSegment): string {
  return `${index}\n${formatSrtTime(segment.start)} --> ${formatSrtTime(segment.end)}\n${segment.text}\n\n`;
}

export function formatSrt(segments: SpeechSegment[]): string {
  return segments.map((segment, i) => formatSrtBlock(i + 1, segment)).join('');
}

export function formatVtt(segments: SpeechSegment[]): string {
  const cues = segments.map(
    (segment) =>
      `${formatVttTime(segment.start)} --> ${formatVttTime(segment.end)}\n${segment.text}\n\n`,
  );
  return `WEBVTT\n\n${cues.join('')}`;
}

const SENTENCE_END = /[.!?…]["»)]?$/;

/**
 * Separator printed before a phrase in plain-text mode. Phrases flow into one paragraph;
 * a new one starts after a pause that follows a finished sentence, or after any long pause.
 * VAD splits at the phrase-length limit leave almost no gap, so they never break a paragraph.
 */
export function phraseSeparator(prev: SpeechSegment | undefined, next: SpeechSegment): string {
  if (!prev) return '';
  const pause = next.start - prev.end;
  if (pause >= PARAGRAPH_PAUSE_SECONDS) return '\n\n';
  if (pause >= SENTENCE_PARAGRAPH_PAUSE_SECONDS && SENTENCE_END.test(prev.text)) return '\n\n';
  return ' ';
}

/** The whole transcript as `brfly t` prints it, without the trailing newline */
export function segmentsToText(segments: SpeechSegment[]): string {
  return segments.map((segment, i) => phraseSeparator(segments[i - 1], segment) + segment.text).join('');
}

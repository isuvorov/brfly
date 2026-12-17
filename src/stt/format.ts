import { PARAGRAPH_PAUSE_SECONDS, SENTENCE_PARAGRAPH_PAUSE_SECONDS } from '../config.js';
import type { SoundEvent, SpeechSegment } from '../types.js';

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

/** `1:05`, `1:02:03` — for event marks in plain text */
export function formatClock(seconds: number): string {
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** `[music 0:00–0:07]` */
export function formatEventMark(event: SoundEvent): string {
  return `[${event.label} ${formatClock(event.start)}–${formatClock(event.end)}]`;
}

/** A cue's text: `S1: …` when the speaker is known */
function cueText(segment: SpeechSegment): string {
  return segment.speaker ? `${segment.speaker}: ${segment.text}` : segment.text;
}

export function formatSrtBlock(index: number, segment: SpeechSegment): string {
  return `${index}\n${formatSrtTime(segment.start)} --> ${formatSrtTime(segment.end)}\n${cueText(segment)}\n\n`;
}

/** Segments and sound events as one time-ordered list of cues */
function cues(segments: SpeechSegment[], events: SoundEvent[]): SpeechSegment[] {
  if (events.length === 0) return segments;
  const marks = events.map((e) => ({ start: e.start, end: e.end, text: `[${e.label}]` }));
  return [...segments, ...marks].sort((a, b) => a.start - b.start);
}

export function formatSrt(segments: SpeechSegment[], events: SoundEvent[] = []): string {
  return cues(segments, events)
    .map((segment, i) => formatSrtBlock(i + 1, segment))
    .join('');
}

export function formatVtt(segments: SpeechSegment[], events: SoundEvent[] = []): string {
  const body = cues(segments, events).map((segment) => {
    // WebVTT's own voice tag, so players can style or filter speakers
    const text = segment.speaker ? `<v ${segment.speaker}>${segment.text}` : segment.text;
    return `${formatVttTime(segment.start)} --> ${formatVttTime(segment.end)}\n${text}\n\n`;
  });
  return `WEBVTT\n\n${body.join('')}`;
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

/**
 * The whole transcript as `brfly t` prints it, without the trailing newline. With speakers,
 * every turn starts a paragraph with `S1: ` (or the name); sound events get a line of their own
 * where they happen: `[music 0:00–0:07]`.
 */
export function segmentsToText(segments: SpeechSegment[], events: SoundEvent[] = []): string {
  let out = '';
  let prev: SpeechSegment | undefined;
  let pending = [...events].sort((a, b) => a.start - b.start);
  const flushEvents = (before: number) => {
    const due = pending.filter((e) => e.start <= before);
    pending = pending.filter((e) => e.start > before);
    for (const event of due) out += `${out ? '\n\n' : ''}${formatEventMark(event)}`;
    return due.length > 0;
  };
  for (const segment of segments) {
    const hadEvent = flushEvents(segment.start);
    const turn = segment.speaker !== undefined && segment.speaker !== prev?.speaker;
    if (!out) {
      // first line
    } else if (hadEvent || turn) {
      out += '\n\n';
    } else {
      out += phraseSeparator(prev, segment);
    }
    out += turn ? `${segment.speaker}: ${segment.text}` : segment.text;
    prev = segment;
  }
  flushEvents(Number.POSITIVE_INFINITY);
  return out;
}

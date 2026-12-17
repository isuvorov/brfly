import type { SpeechStats } from './speechService.js';

/** HTTP requests by route and status, next to the speech counters */
export interface HttpCounters {
  /** `${route} ${status}` → count */
  requests: Record<string, number>;
}

export function countRequest(http: HttpCounters, route: string, status: number): void {
  const key = `${route} ${status}`;
  http.requests[key] = (http.requests[key] ?? 0) + 1;
}

const escapeLabel = (value: string) =>
  value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');

function labels(pairs: Record<string, string>): string {
  const body = Object.entries(pairs)
    .map(([key, value]) => `${key}="${escapeLabel(value)}"`)
    .join(',');
  return body ? `{${body}}` : '';
}

/**
 * Prometheus text exposition (version 0.0.4), no client library: a handful of counters and
 * gauges an uptime monitor or Grafana reads. ×realtime = audio_seconds / processing_seconds.
 */
export function renderMetrics(
  stats: SpeechStats,
  http: HttpCounters,
  info: { version: string },
  now: number = Date.now(),
): string {
  const out: string[] = [];
  const metric = (
    name: string,
    type: 'counter' | 'gauge',
    help: string,
    samples: Array<[Record<string, string>, number]>,
  ) => {
    out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
    for (const [pairs, value] of samples) out.push(`${name}${labels(pairs)} ${value}`);
  };
  const models = Object.entries(stats.byModel);

  metric('brfly_info', 'gauge', 'Version and the loaded model', [
    [{ version: info.version, model: stats.model }, 1],
  ]);
  metric('brfly_uptime_seconds', 'gauge', 'Seconds since the server started', [
    [{}, Math.round((now - stats.startedAt) / 1000)],
  ]);
  metric('brfly_busy', 'gauge', '1 while a file is being recognized', [[{}, stats.busy ? 1 : 0]]);
  metric('brfly_queue_length', 'gauge', 'Jobs waiting for the recognizer', [[{}, stats.queued]]);
  metric(
    'brfly_transcriptions_total',
    'counter',
    'Transcription jobs by answering model',
    models.map(([model, c]) => [{ model }, c.requests]),
  );
  metric(
    'brfly_transcription_failures_total',
    'counter',
    'Failed transcription jobs by model',
    models.map(([model, c]) => [{ model }, c.failed]),
  );
  metric('brfly_transcriptions_cancelled_total', 'counter', 'Jobs whose caller went away', [
    [{}, stats.cancelled],
  ]);
  metric(
    'brfly_transcriptions_by_source_total',
    'counter',
    'Transcription jobs by interface',
    Object.entries(stats.bySource).map(([source, count]) => [{ source }, count]),
  );
  metric(
    'brfly_audio_seconds_total',
    'counter',
    'Seconds of recognized audio',
    models.map(([model, c]) => [{ model }, Number(c.audioSeconds.toFixed(3))]),
  );
  metric(
    'brfly_processing_seconds_total',
    'counter',
    'Seconds spent recognizing (and refining)',
    models.map(([model, c]) => [{ model }, Number(c.processingSeconds.toFixed(3))]),
  );
  metric(
    'brfly_http_requests_total',
    'counter',
    'HTTP requests by route and status',
    Object.entries(http.requests).map(([key, count]) => {
      const [route, status] = key.split(' ');
      return [{ route, status }, count];
    }),
  );
  return `${out.join('\n')}\n`;
}

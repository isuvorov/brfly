import { log } from '../utils/log.js';

export interface OllamaAvailability {
  available: boolean;
  error?: string;
}

export interface OllamaGenerateResult {
  response: string;
  totalDuration?: number;
}

export async function checkOllamaAvailability(baseUrl: string): Promise<OllamaAvailability> {
  try {
    log.debug(`Ollama: checking availability at ${baseUrl}/api/tags`);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${baseUrl}/api/tags`, { signal: controller.signal });
    clearTimeout(timeout);
    if (!res.ok) {
      log.debug(`Ollama: not available, HTTP ${res.status}`);
      return { available: false, error: `HTTP ${res.status}` };
    }
    log.debug(`Ollama: available`);
    return { available: true };
  } catch (err: any) {
    log.debug(`Ollama: not available, ${err.message || err}`);
    return { available: false, error: err.message || String(err) };
  }
}

export async function checkModelAvailable(baseUrl: string, model: string): Promise<boolean> {
  try {
    log.debug(`Ollama: checking model "${model}" at ${baseUrl}`);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${baseUrl}/api/tags`, { signal: controller.signal });
    clearTimeout(timeout);
    if (!res.ok) {
      log.debug(`Ollama: model check failed, HTTP ${res.status}`);
      return false;
    }

    const data = (await res.json()) as { models?: Array<{ name: string }> };
    if (!data.models) {
      log.debug(`Ollama: no models found in response`);
      return false;
    }

    const available = data.models.map((m) => m.name);
    const found = data.models.some((m) => m.name === model || m.name.startsWith(`${model}-`));
    log.debug(
      `Ollama: model "${model}" ${found ? 'found' : 'NOT found'}. Available: ${available.join(', ')}`,
    );
    return found;
  } catch (err: any) {
    log.debug(`Ollama: model check error: ${err.message || err}`);
    return false;
  }
}

export async function generateWithOllama(
  baseUrl: string,
  model: string,
  prompt: string,
  system?: string,
  numPredict?: number,
): Promise<OllamaGenerateResult> {
  const body: Record<string, unknown> = {
    model,
    prompt,
    stream: false,
    options: {
      temperature: 0.3,
      num_predict: numPredict ?? 2048,
    },
  };
  if (system) {
    body.system = system;
  }

  log.debug(
    `Ollama: POST ${baseUrl}/api/generate model=${model}, prompt=${prompt.length} chars, system=${system?.length ?? 0} chars, num_predict=${numPredict ?? 2048}`,
  );

  const startMs = Date.now();
  const res = await fetch(`${baseUrl}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Ollama API error: HTTP ${res.status} — ${text.slice(0, 500)}`);
  }

  const data = (await res.json()) as { response?: string; total_duration?: number };
  const wallMs = Date.now() - startMs;
  const ollamaMs = data.total_duration ? Math.round(data.total_duration / 1e6) : 0;

  if (!data.response) {
    log.warn(`Ollama: empty response after ${wallMs}ms (ollama: ${ollamaMs}ms)`);
    throw new Error('Ollama returned empty response');
  }

  log.debug(
    `Ollama: response ${data.response.length} chars, wall=${wallMs}ms, ollama=${ollamaMs}ms`,
  );

  return {
    response: data.response,
    totalDuration: data.total_duration,
  };
}

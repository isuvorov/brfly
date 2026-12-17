import { z } from 'zod';

/**
 * `~/.config/brfly/config.json`. Every key is the JSON face of an environment variable the
 * code already reads, so `toEnvironment()` is the whole integration: nothing downstream knows
 * a file exists. Precedence: flag > env > file > default.
 */
export const userConfigSchema = z
  .object({
    $schema: z.string().optional(),
    host: z.string().min(1).optional().describe('Interface brfly serve listens on (BRFLY_HOST)'),
    port: z.number().int().min(1).max(65535).optional().describe('Port (BRFLY_PORT). Default 8765'),
    apiKey: z
      .string()
      .min(1)
      .optional()
      .describe('Bearer key for the OpenAI API and MCP (BRFLY_API_KEY)'),
    model: z
      .string()
      .min(1)
      .optional()
      .describe('Speech model to serve (BRFLY_MODEL). Default gigaam'),
    threads: z.number().int().min(1).optional().describe('CPU threads (BRFLY_THREADS)'),
    maxMb: z
      .number()
      .positive()
      .optional()
      .describe('Largest upload, MB (BRFLY_MAX_MB). Default 25'),
    modelsDir: z.string().min(1).optional().describe('Where models live (BRFLY_MODELS_DIR)'),
    llm: z
      .object({
        url: z
          .string()
          .min(1)
          .optional()
          .describe('OpenAI-compatible base URL (BRFLY_LLM_BASE_URL)'),
        model: z.string().min(1).optional().describe('LLM model (BRFLY_LLM_MODEL)'),
        apiKey: z.string().min(1).optional().describe('LLM key (BRFLY_LLM_API_KEY)'),
      })
      .strict()
      .optional()
      .describe('The LLM pass of the precise tier (gigaam-precise, --precise)'),
    dictionary: z
      .string()
      .min(1)
      .optional()
      .describe('File with names and terms for the LLM pass (BRFLY_DICTIONARY)'),
  })
  .strict();

export type UserConfig = z.infer<typeof userConfigSchema>;

/** `"_note": "…"` or `"//": "…"` are comments: JSON has none. Other unknown keys stay errors */
export function stripCommentKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripCommentKeys);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !/^(_|\/\/)/.test(key))
      .map(([key, inner]) => [key, stripCommentKeys(inner)]),
  );
}

/** One environment variable per setting */
export function toEnvironment(config: UserConfig): Array<{ name: string; value: string }> {
  const pairs: Array<[string, string | number | undefined]> = [
    ['BRFLY_HOST', config.host],
    ['BRFLY_PORT', config.port],
    ['BRFLY_API_KEY', config.apiKey],
    ['BRFLY_MODEL', config.model],
    ['BRFLY_THREADS', config.threads],
    ['BRFLY_MAX_MB', config.maxMb],
    ['BRFLY_MODELS_DIR', config.modelsDir],
    ['BRFLY_LLM_BASE_URL', config.llm?.url],
    ['BRFLY_LLM_MODEL', config.llm?.model],
    ['BRFLY_LLM_API_KEY', config.llm?.apiKey],
    ['BRFLY_DICTIONARY', config.dictionary],
  ];
  return pairs
    .filter((pair): pair is [string, string | number] => pair[1] !== undefined)
    .map(([name, value]) => ({ name, value: String(value) }));
}

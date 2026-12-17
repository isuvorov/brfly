import type { Options } from 'yargs';
import type { PreciseOptions } from '../types.js';

/** LLM flags shared by `brfly t --precise` and `brfly serve` (gigaam-precise) */
export const PRECISE_ARG_OPTIONS = {
  'llm-url': {
    type: 'string',
    description:
      'OpenAI-compatible API for the precise tier, e.g. http://litellm:4000/v1 (env BRFLY_LLM_BASE_URL)',
  },
  'llm-model': {
    type: 'string',
    description: 'LLM that corrects the transcript (env BRFLY_LLM_MODEL)',
  },
  'llm-key': { type: 'string', description: 'API key for the LLM (env BRFLY_LLM_API_KEY)' },
  dict: {
    type: 'string',
    description: 'Names and terms for the LLM, one per line (env BRFLY_DICTIONARY)',
  },
} satisfies Record<string, Options>;

export function pickPreciseArgs(argv: {
  llmUrl?: string;
  llmModel?: string;
  llmKey?: string;
  dict?: string;
}): PreciseOptions {
  return { llmUrl: argv.llmUrl, llmModel: argv.llmModel, llmKey: argv.llmKey, dict: argv.dict };
}

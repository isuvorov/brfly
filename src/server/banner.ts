import { APP_NAME, APP_VERSION } from '../config.js';
import { bold, cyan, dim, green, magenta, print, yellow } from './logger.js';

/**
 * The startup banner: setup help for a person at a terminal — URLs, the key, ready-made
 * MCP and LiteLLM configs. Terminal only: it carries the key, so it never goes to a log file.
 */

export interface BannerInfo {
  /** Base URL clients use, e.g. http://127.0.0.1:8765 */
  url: string;
  models: string[];
  threads: number;
  apiKey?: string;
  /** Listening on every interface */
  exposed: boolean;
  configFile?: string;
}

/** Claude Code / Cursor / any client that sends headers: the key stays out of the URL */
export function mcpHttpConfig(url: string, apiKey?: string): object {
  return {
    mcpServers: {
      [APP_NAME]: {
        type: 'http',
        url: `${url}/mcp`,
        ...(apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : {}),
      },
    },
  };
}

export function mcpStdioConfig(): object {
  return { mcpServers: { [APP_NAME]: { command: 'npx', args: ['-y', APP_NAME, 'mcp'] } } };
}

/** model_list entries for LiteLLM's proxy config, one per served model */
export function litellmModelList(url: string, models: string[]): string {
  const lines = ['model_list:'];
  for (const model of models) {
    const name = model.split(':')[0];
    lines.push(
      `  - model_name: ${name}`,
      '    litellm_params:',
      `      model: openai/${name}`,
      `      api_base: ${url}/v1`,
      '      api_key: os.environ/BRFLY_API_KEY',
      '    model_info: { mode: audio_transcription }',
    );
  }
  return lines.join('\n');
}

function section(title: string, lines: string[]) {
  print(dim(`  ── ${title} ──`));
  for (const line of lines) print(`  ${dim(line)}`);
  print();
}

export function printBanner(info: BannerInfo): void {
  const arrow = green(bold('➜'));
  const row = (label: string, value: string) => print(`  ${arrow}  ${label.padEnd(9)} ${value}`);
  print();
  print(
    `  ${bold(green(APP_NAME))} ${dim(`v${APP_VERSION}`)}  ${dim(`${info.models.join(', ')} · ${info.threads} threads`)}`,
  );
  print();
  row('OpenAI:', cyan(`${info.url}/v1/audio/transcriptions`));
  row('MCP:', magenta(`${info.url}/mcp`));
  row('Health:', `${cyan(`${info.url}/health`)} ${dim('·')} ${cyan('/metrics')}`);
  if (info.apiKey) row('API key:', yellow(info.apiKey));
  else
    row(
      'API key:',
      yellow(info.exposed ? 'NONE — anyone on the network can use it' : 'none (localhost only)'),
    );
  if (info.configFile) row('Config:', dim(info.configFile));
  print();
  const key = info.apiKey ? ` --header "Authorization: Bearer ${info.apiKey}"` : '';
  section('Claude Code', [`claude mcp add --transport http ${APP_NAME} ${info.url}/mcp${key}`]);
  section(
    'MCP config (HTTP)',
    JSON.stringify(mcpHttpConfig(info.url, info.apiKey), null, 2).split('\n'),
  );
  section('MCP config (stdio, no server)', JSON.stringify(mcpStdioConfig(), null, 2).split('\n'));
  section('LiteLLM', litellmModelList(info.url, info.models).split('\n'));
}

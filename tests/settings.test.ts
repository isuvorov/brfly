import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyUserConfig, configPath, parseUserConfig } from '../src/settings/load.js';
import { toEnvironment } from '../src/settings/schema.js';

describe('config file', () => {
  test('lives in XDG config, BRFLY_CONFIG overrides', () => {
    expect(configPath('/home/u', {})).toBe('/home/u/.config/brfly/config.json');
    expect(configPath('/home/u', { XDG_CONFIG_HOME: '/cfg' })).toBe('/cfg/brfly/config.json');
    expect(configPath('/home/u', { BRFLY_CONFIG: '/x.json' })).toBe('/x.json');
  });

  test('every key maps to the env var the code reads', () => {
    const config = parseUserConfig(
      JSON.stringify({
        port: 9000,
        apiKey: 'k',
        threads: 4,
        llm: { url: 'http://litellm/v1', model: 'gpt', apiKey: 'l' },
        dictionary: '~/team.txt',
        _note: 'comment keys are ignored',
        '//': 'so is this',
      }),
      'c.json',
    );
    expect(toEnvironment(config)).toEqual([
      { name: 'BRFLY_PORT', value: '9000' },
      { name: 'BRFLY_API_KEY', value: 'k' },
      { name: 'BRFLY_THREADS', value: '4' },
      { name: 'BRFLY_LLM_BASE_URL', value: 'http://litellm/v1' },
      { name: 'BRFLY_LLM_MODEL', value: 'gpt' },
      { name: 'BRFLY_LLM_API_KEY', value: 'l' },
      { name: 'BRFLY_DICTIONARY', value: '~/team.txt' },
    ]);
  });

  test('models, pull, speakers and events for brfly serve', () => {
    const config = parseUserConfig(
      JSON.stringify({
        models: ['parakeet', 'whisper:turbo'],
        pull: false,
        speakers: 'auto',
        events: true,
      }),
      'c.json',
    );
    expect(toEnvironment(config)).toEqual([
      { name: 'BRFLY_MODELS', value: 'parakeet,whisper:turbo' },
      { name: 'BRFLY_PULL', value: '0' },
      { name: 'BRFLY_SPEAKERS', value: 'auto' },
      { name: 'BRFLY_EVENTS', value: '1' },
    ]);
    expect(toEnvironment(parseUserConfig('{"speakers": false}', 'c.json'))).toEqual([
      { name: 'BRFLY_SPEAKERS', value: 'off' },
    ]);
  });

  test('a typo is an error, not silence', () => {
    expect(() => parseUserConfig('{"prot": 1}', 'c.json')).toThrow('c.json is invalid');
    expect(() => parseUserConfig('{', 'c.json')).toThrow('not valid JSON');
  });

  test('env beats the file; the file fills the gaps and warns when others can read keys', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brfly-config-'));
    const file = join(dir, 'config.json');
    writeFileSync(file, JSON.stringify({ port: 9000, apiKey: 'from-file' }));
    chmodSync(file, 0o644);
    const env: Record<string, string | undefined> = { BRFLY_API_KEY: 'from-env' };
    const applied = applyUserConfig(env, file);
    expect(env).toEqual({ BRFLY_API_KEY: 'from-env', BRFLY_PORT: '9000' });
    expect(applied).toMatchObject({ loaded: true, keys: ['BRFLY_PORT'] });
    expect(applied.warnings[0]).toContain('chmod 600');
    expect(applyUserConfig({}, join(dir, 'missing.json')).loaded).toBe(false);
  });
});

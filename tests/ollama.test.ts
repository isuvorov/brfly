import { describe, expect, test } from 'bun:test';
import { checkOllamaAvailability } from '../src/brief/ollama.js';

describe('ollama', () => {
  test('checkOllamaAvailability returns structured result', async () => {
    const result = await checkOllamaAvailability('http://localhost:11434');
    expect(result).toHaveProperty('available');
    expect(typeof result.available).toBe('boolean');
    if (!result.available) {
      expect(result).toHaveProperty('error');
    }
  });

  test('checkOllamaAvailability returns unavailable for bad URL', async () => {
    const result = await checkOllamaAvailability('http://localhost:19999');
    expect(result.available).toBe(false);
    expect(result.error).toBeDefined();
  });
});

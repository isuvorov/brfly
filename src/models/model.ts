import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { getModelFileName, MODEL_SEARCH_DIRS, resolveModelAlias } from '../config.js';
import { log } from '../utils/log.js';

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function resolveModelPath(
  model: string,
  explicitPath?: string,
  silent?: boolean,
): Promise<string> {
  if (explicitPath) {
    if (await fileExists(explicitPath)) {
      return explicitPath;
    }
    throw new Error(`Model file not found at explicit path: ${explicitPath}`);
  }

  const resolved = resolveModelAlias(model);
  const fileName = getModelFileName(model);

  for (const dir of MODEL_SEARCH_DIRS) {
    const candidate = join(dir, fileName);
    if (await fileExists(candidate)) {
      if (!silent) log.debug(`Found model: ${candidate}`);
      return candidate;
    }
  }

  const searchedPaths = MODEL_SEARCH_DIRS.map((d) => join(d, fileName)).join('\n  ');
  throw new Error(
    `Model "${resolved}" (${fileName}) not found.\n` +
      `Searched:\n  ${searchedPaths}\n\n` +
      `To download, run:\n` +
      `  brfly pull whisper:${resolved}\n`,
  );
}

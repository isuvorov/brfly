import { access, readdir, stat } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { ollamaModelSlug, SUPPORTED_EXTENSIONS } from '../config.js';
import type { FileInfo } from '../types.js';

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export function isSupportedExtension(ext: string): boolean {
  return (SUPPORTED_EXTENSIONS as readonly string[]).includes(ext);
}

export function formatPathForLog(filePath: string, baseDir: string): string {
  const dir = dirname(filePath);
  return dir === baseDir ? basename(filePath) : filePath;
}

export async function discoverFiles(
  inputPath: string,
): Promise<{ files: string[]; basePath: string }> {
  const stats = await stat(inputPath);

  if (stats.isFile()) {
    const ext = extname(inputPath);
    if (!isSupportedExtension(ext)) {
      throw new Error(`Unsupported file type: ${ext} (${inputPath})`);
    }
    return { files: [basename(inputPath)], basePath: dirname(inputPath) };
  }

  if (stats.isDirectory()) {
    const entries = await readdir(inputPath);
    const files = entries.filter((f) => isSupportedExtension(extname(f)));
    return { files, basePath: inputPath };
  }

  throw new Error(`Path is neither file nor directory: ${inputPath}`);
}

export interface GetFilesStatusOptions {
  brief?: boolean;
  force?: boolean;
  ollamaModels?: string[];
}

export async function getFilesStatus(
  rawFiles: string[],
  inputBasePath: string,
  outputDir: string,
  model: string,
  opts?: GetFilesStatusOptions,
): Promise<FileInfo[]> {
  const brief = opts?.brief ?? false;
  const force = opts?.force ?? false;

  const filesMap = new Map<string, { name: string; hasMov: boolean; hasMp3: boolean }>();

  for (const file of rawFiles) {
    const ext = extname(file);
    if (!isSupportedExtension(ext)) continue;

    const name = basename(file, ext);
    if (!filesMap.has(name)) {
      filesMap.set(name, { name, hasMov: false, hasMp3: false });
    }
    const info = filesMap.get(name)!;
    if (ext === '.mov') info.hasMov = true;
    if (ext === '.mp3') info.hasMp3 = true;
  }

  const result: FileInfo[] = [];

  for (const [name, info] of filesMap) {
    const mp3InInput = join(inputBasePath, `${name}.mp3`);
    const mp3InOutput = join(outputDir, `${name}.mp3`);
    const hasMp3File =
      info.hasMp3 || (await fileExists(mp3InInput)) || (await fileExists(mp3InOutput));

    const txtFile = join(outputDir, `${name}.${model}.txt`);
    const hasTxtFile = await fileExists(txtFile);

    const ollamaModels = opts?.ollamaModels ?? [];
    let hasBriefFile = false;
    let hasBriefRenderFiles = false;
    if (ollamaModels.length > 0) {
      hasBriefFile = true;
      hasBriefRenderFiles = true;
      for (const om of ollamaModels) {
        const slug = ollamaModelSlug(om);
        const bf = join(outputDir, `${name}.${model}.${slug}.brief.json`);
        if (!(await fileExists(bf))) {
          hasBriefFile = false;
          hasBriefRenderFiles = false;
          break;
        }
        const md = join(outputDir, `${name}.${model}.${slug}.brief.md`);
        const html = join(outputDir, `${name}.${model}.${slug}.brief.html`);
        if (!(await fileExists(md)) || !(await fileExists(html))) {
          hasBriefRenderFiles = false;
        }
      }
    }

    const actions: string[] = [];
    if (force) {
      if (info.hasMov) actions.push('convert to MP3');
      actions.push('transcribe to TXT');
      if (brief) actions.push('generate brief');
    } else {
      if (info.hasMov && !hasMp3File) {
        actions.push('convert to MP3');
      }
      if ((hasMp3File || info.hasMov) && !hasTxtFile) {
        actions.push('transcribe to TXT');
      }
      if (brief && hasTxtFile && !hasBriefFile) {
        actions.push('generate brief');
      } else if (brief && hasBriefFile && !hasBriefRenderFiles) {
        actions.push('re-render brief');
      }
    }

    result.push({
      name,
      hasMov: info.hasMov,
      hasMp3: hasMp3File,
      hasTxt: hasTxtFile,
      hasBrief: hasBriefFile,
      actions,
      needsProcessing: actions.length > 0,
    });
  }

  return result;
}

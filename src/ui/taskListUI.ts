import { access, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { bold, cyan, dim, green, yellow } from 'colorette';
import { Listr } from 'listr2';
import { generateBrief, rerenderBrief } from '../brief/generateBrief.js';
import { generateIndex } from '../brief/generateIndex.js';
import { getLangName, parseOllamaModels, resolveModelAlias } from '../config.js';
import { convertToMp3 } from '../media/convertToMp3.js';
import { extractFrames } from '../media/extractFrames.js';
import { detectLanguage } from '../stt/detectLanguage.js';
import { transcribeWithWhisper } from '../stt/transcribe.js';
import type { CliOptions, FileInfo, ProgressCallback, SpriteSheetInfo } from '../types.js';
import type { TimingTracker } from '../utils/timing.js';

const MAX_VISIBLE = 12;
const HEAD_COUNT = 10;
const TAIL_COUNT = 2;

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

function elapsedSuffix(seconds: number): string {
  return seconds > 0 ? ` [${formatElapsed(seconds)}]` : '';
}

interface TaskListContext {
  frameFiles: Record<string, string[]>;
  spriteSheets: Record<string, SpriteSheetInfo | null>;
  detectedLanguages: Record<string, string>;
}

export type Issue = { level: 'warn' | 'error'; file: string; message: string };

export function buildTaskList(
  files: FileInfo[],
  inputBasePath: string,
  outputDir: string,
  modelPath: string,
  opts: CliOptions,
  timing: TimingTracker,
  issues?: Issue[],
): Listr<TaskListContext> {
  const resolvedModel = resolveModelAlias(opts.model);

  const total = files.length;
  const needsCollapse = total > MAX_VISIBLE;

  function buildFileTask(fileInfo: FileInfo, index: number) {
    const ext = fileInfo.hasMov ? '.mov' : '.mp3';
    const sourceFile = join(inputBasePath, `${fileInfo.name}${ext}`);
    const mp3File = join(outputDir, `${fileInfo.name}.mp3`);
    const txtFile = join(outputDir, `${fileInfo.name}.${resolvedModel}.txt`);
    const progress = total > 1 ? `[${index + 1}/${total}] ` : '';

    return {
      title: `${progress}${fileInfo.name}${ext}`,
      task: (_ctx: TaskListContext, parentTask: any) =>
        parentTask.newListr(
          [
            {
              title: 'Convert to MP3',
              skip: () => {
                if (!fileInfo.hasMov) return 'Not a MOV file';
                return false;
              },
              task: async (_ctx: TaskListContext, task: any) => {
                const cb: ProgressCallback = {
                  updateOutput: (text) => {
                    task.output = text;
                  },
                };

                if (!opts.force && (await fileExists(mp3File))) {
                  task.skip('MP3 exists');
                  return;
                }

                timing.incrementFiles();
                const result = await convertToMp3(sourceFile, mp3File, cb);
                timing.addFfmpeg(result.elapsed);
                task.title = `Convert to MP3${elapsedSuffix(result.elapsed)}`;
              },
            },
            {
              title: 'Extract frames',
              skip: () => {
                if (!fileInfo.hasMov) return 'Not a MOV file';
                if (!opts.frames) return 'Frames disabled';
                return false;
              },
              task: async (ctx: TaskListContext, task: any) => {
                const cb: ProgressCallback = {
                  updateOutput: (text) => {
                    task.output = text;
                  },
                };
                const result = await extractFrames(sourceFile, outputDir, fileInfo.name, cb);
                ctx.frameFiles = ctx.frameFiles || {};
                ctx.frameFiles[fileInfo.name] = result.frameFiles;
                ctx.spriteSheets = ctx.spriteSheets || {};
                ctx.spriteSheets[fileInfo.name] = result.spriteSheet;
                const count = result.frameFiles.length;
                task.title = `Extract frames (${count} frames)${elapsedSuffix(result.elapsed)}`;
              },
            },
            {
              title: 'Detect language',
              skip: async () => {
                if (opts.language !== 'auto') return `Language set to ${opts.language}`;
                if (!opts.force && (await fileExists(txtFile))) return 'TXT exists';
                return false;
              },
              task: async (ctx: TaskListContext, task: any) => {
                const cb: ProgressCallback = {
                  updateOutput: (text) => {
                    task.output = text;
                  },
                };

                let actualMp3 = mp3File;
                if (!(await fileExists(actualMp3))) {
                  const mp3InInput = join(inputBasePath, `${fileInfo.name}.mp3`);
                  if (await fileExists(mp3InInput)) {
                    actualMp3 = mp3InInput;
                  }
                }

                const detection = await detectLanguage(actualMp3, modelPath, opts.threads, cb);
                ctx.detectedLanguages = ctx.detectedLanguages || {};
                ctx.detectedLanguages[fileInfo.name] = detection.language;
                const langName = getLangName(detection.language);
                task.title = `Detect language → ${langName} (${detection.language}) [${detection.detectionModel}, ${detection.elapsed}s]`;
              },
            },
            {
              title: 'Transcribe',
              skip: async () => {
                if (!opts.force && (await fileExists(txtFile))) return 'TXT exists';
                return false;
              },
              task: async (ctx: TaskListContext, task: any) => {
                const cb: ProgressCallback = {
                  updateOutput: (text) => {
                    task.output = text;
                  },
                };

                // Find the MP3 file
                let actualMp3 = mp3File;
                if (!(await fileExists(actualMp3))) {
                  const mp3InInput = join(inputBasePath, `${fileInfo.name}.mp3`);
                  if (await fileExists(mp3InInput)) {
                    actualMp3 = mp3InInput;
                  }
                }

                const language = ctx.detectedLanguages?.[fileInfo.name] ?? opts.language;
                const result = await transcribeWithWhisper(
                  actualMp3,
                  outputDir,
                  modelPath,
                  fileInfo.name,
                  language,
                  resolvedModel,
                  opts.threads,
                  cb,
                );
                timing.addWhisper(result.elapsed);
                task.title = `Transcribe${elapsedSuffix(result.elapsed)}`;
              },
            },
            ...parseOllamaModels(opts.ollamaModels).map((ollamaModel) => ({
              title: `Brief (${ollamaModel})`,
              skip: () => {
                if (!opts.brief) return 'Brief disabled';
                return false;
              },
              task: async (ctx: TaskListContext, task: any) => {
                const cb: ProgressCallback = {
                  updateOutput: (text) => {
                    task.output = text;
                  },
                };
                const frameFiles = ctx.frameFiles?.[fileInfo.name] || [];
                const spriteSheet = ctx.spriteSheets?.[fileInfo.name] ?? null;
                try {
                  const result = await generateBrief(
                    fileInfo.name,
                    outputDir,
                    resolvedModel,
                    {
                      style: opts.briefStyle,
                      briefLang: opts.briefLang,
                      ollamaModel,
                      ollamaBaseUrl: opts.ollamaBaseUrl,
                    },
                    frameFiles,
                    cb,
                    opts.force,
                    spriteSheet,
                    opts.retries,
                    opts.rerender,
                  );
                  if ('skipped' in result) {
                    if (result.skipped !== 'Brief already exists') {
                      issues?.push({
                        level: 'warn',
                        file: fileInfo.name,
                        message: `${ollamaModel}: ${result.skipped}`,
                      });
                    }
                    task.skip(result.skipped);
                  } else {
                    timing.addOllama(result.elapsed);
                    task.title = `Brief (${ollamaModel})${elapsedSuffix(result.elapsed)}`;
                  }
                } catch (err: any) {
                  issues?.push({
                    level: 'error',
                    file: fileInfo.name,
                    message: `${ollamaModel}: ${err.message || err}`,
                  });
                  throw err;
                }
              },
            })),
          ],
          { concurrent: false, exitOnError: false },
        ),
    };
  }

  let taskItems: any[];

  if (needsCollapse) {
    const head = files.slice(0, HEAD_COUNT).map((f, i) => buildFileTask(f, i));
    const middle = files.slice(HEAD_COUNT, total - TAIL_COUNT);
    const tail = files
      .slice(total - TAIL_COUNT)
      .map((f, i) => buildFileTask(f, total - TAIL_COUNT + i));

    const collapsedTask = {
      title: dim(`... and ${middle.length} more files ...`),
      task: (_ctx: TaskListContext, parentTask: any) =>
        parentTask.newListr(
          middle.map((f, i) => buildFileTask(f, HEAD_COUNT + i)),
          { concurrent: false, exitOnError: false },
        ),
    };

    taskItems = [...head, collapsedTask, ...tail];
  } else {
    taskItems = files.map((f, i) => buildFileTask(f, i));
  }

  // Add index generation as final task
  if (opts.brief) {
    taskItems.push({
      title: 'Generate index',
      task: async (_ctx: TaskListContext, task: any) => {
        const result = await generateIndex(outputDir);
        if (result.count > 0) {
          task.title = `Generate index (${result.count} briefs)`;
        } else {
          task.skip('No briefs found');
        }
      },
    });
  }

  const briefInfo = opts.brief ? `  ${dim('brief:')} ${yellow(opts.ollamaModels)}` : '';
  const header = `${bold(cyan('brfly'))}  ${dim('whisper:')} ${green(resolvedModel)}  ${dim('lang:')} ${yellow(opts.language)}${briefInfo}`;

  return new Listr<TaskListContext>(
    [
      {
        title: header,
        task: (_ctx, parentTask) =>
          parentTask.newListr<TaskListContext>(taskItems, {
            concurrent: false,
            exitOnError: false,
          }),
      },
    ],
    {
      concurrent: false,
      rendererOptions: {
        collapseSubtasks: false,
        ...(needsCollapse ? { collapseSkips: true } : {}),
      },
      fallbackRendererCondition: () => !process.stdout.isTTY || opts.verbose,
    },
  );
}

export function buildRerenderTaskList(
  jsonFiles: string[],
  outputDir: string,
  opts: CliOptions,
): Listr<Record<string, never>> {
  const total = jsonFiles.length;

  const taskItems = jsonFiles.map((file, index) => {
    const progress = total > 1 ? `[${index + 1}/${total}] ` : '';
    return {
      title: `${progress}Rerender ${file.replace('.brief.json', '')}`,
      task: async (_ctx: Record<string, never>, task: any) => {
        const cb: ProgressCallback = {
          updateOutput: (text) => {
            task.output = text;
          },
        };
        const jsonPath = join(outputDir, file);

        // Find matching frame files for this brief
        const entries = await readdir(outputDir);
        const withoutExt = file.replace('.brief.json', '');
        const nameMatch = withoutExt.match(/^(.+?)\.[^.]+\.[^.]+$/);
        const name = nameMatch ? nameMatch[1] : withoutExt;
        const frameFiles = entries
          .filter((f) => f.startsWith(`${name}_`) && f.endsWith('.png') && !f.includes('_sprites'))
          .map((f) => join(outputDir, f));

        const result = await rerenderBrief(jsonPath, outputDir, frameFiles, cb);
        if ('skipped' in result) {
          task.skip(result.skipped);
        } else {
          task.title = `${progress}Rerender ${file.replace('.brief.json', '')}${elapsedSuffix(result.elapsed)}`;
        }
      },
    };
  });

  // Add index generation as final task
  taskItems.push({
    title: 'Generate index',
    task: async (_ctx: Record<string, never>, task: any) => {
      const result = await generateIndex(outputDir);
      if (result.count > 0) {
        task.title = `Generate index (${result.count} briefs)`;
      } else {
        task.skip('No briefs found');
      }
    },
  } as any);

  const header = `${bold(cyan('brfly'))}  ${dim('rerender')}  ${yellow(`${jsonFiles.length} brief(s)`)}`;

  return new Listr<Record<string, never>>(
    [
      {
        title: header,
        task: (_ctx: Record<string, never>, parentTask: any) =>
          parentTask.newListr(taskItems, {
            concurrent: false,
            exitOnError: false,
          }),
      },
    ],
    {
      concurrent: false,
      rendererOptions: {
        collapseSubtasks: false,
      },
      fallbackRendererCondition: () => !process.stdout.isTTY || opts.verbose,
    },
  );
}

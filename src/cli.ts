#!/usr/bin/env node
// The config file goes into process.env before config.ts computes its defaults
import './settings/autoload.js';
import { access, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dim, green } from 'colorette';
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { DEFAULT_MAX_PARSE_RETRIES, generateBrief } from './brief/generateBrief.js';
import { generateIndex } from './brief/generateIndex.js';
import { isDaemonCommand, runDaemonCommand } from './commands/daemon.js';
import { isMcpCommand, parseMcpArgs, runMcp } from './commands/mcp.js';
import { isModelCommand, runModelCommand } from './commands/modelsCli.js';
import { isQuickTextCommand, parseQuickTextArgs, runQuickText } from './commands/quickText.js';
import { isServeCommand, parseServeArgs, runServe } from './commands/serve.js';
import { isVoicesCommand, runVoicesCommand } from './commands/voices.js';
import {
  DEFAULT_BRIEF_LANG,
  DEFAULT_BRIEF_STYLE,
  DEFAULT_LANGUAGE,
  DEFAULT_MODEL,
  DEFAULT_OLLAMA_BASE_URL,
  DEFAULT_OLLAMA_MODELS,
  getLangName,
  parseOllamaModels,
  resolveModelAlias,
} from './config.js';
import { convertToMp3 } from './media/convertToMp3.js';
import { extractFrames } from './media/extractFrames.js';
import { resolveModelPath } from './models/model.js';
import { detectLanguage } from './stt/detectLanguage.js';
import { transcribeWithWhisper } from './stt/transcribe.js';
import type { BriefStyle, CliOptions, FileInfo } from './types.js';
import { buildTaskList } from './ui/taskListUI.js';
import { discoverFiles, getFilesStatus } from './utils/files.js';
import { log } from './utils/log.js';
import { TimingTracker } from './utils/timing.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function parseArgs(): CliOptions {
  const argv = yargs(hideBin(process.argv))
    .scriptName('brfly')
    .usage(
      '$0 [path] [options]\n$0 t <file...>  Quick voice-to-text to stdout (see: $0 t --help)\n$0 pull <model>  Download a model (also: $0 list, $0 rm)\n$0 serve  OpenAI-compatible transcription server (see: $0 serve --help)',
    )
    .positional('path', {
      type: 'string',
      describe: 'Input directory with media files or single file',
      default: __dirname,
    })
    .option('output-dir', {
      alias: 'o',
      type: 'string',
      description: 'Output directory for results (default: same as input)',
    })
    .option('model', {
      alias: 'm',
      type: 'string',
      description: 'Whisper model to use (tiny, base, small, medium, large)',
      default: DEFAULT_MODEL,
    })
    .option('model-path', {
      type: 'string',
      description: 'Explicit path to .bin model file',
    })
    .option('language', {
      alias: 'l',
      type: 'string',
      description: 'Language code (ISO 639-1)',
      default: DEFAULT_LANGUAGE,
    })
    .option('threads', {
      alias: 't',
      type: 'number',
      description: 'Number of CPU threads',
    })
    .option('frames', {
      type: 'boolean',
      description: 'Extract frames from MOV files',
      default: true,
    })
    .option('brief', {
      type: 'boolean',
      description: 'Generate MD brief with LLM summary via Ollama',
      default: true,
    })
    .option('brief-style', {
      type: 'string',
      choices: ['short', 'keypoints', 'structured'] as const,
      description: 'Brief style',
      default: DEFAULT_BRIEF_STYLE,
    })
    .option('brief-lang', {
      type: 'string',
      description: 'Language for brief output (ISO 639-1 code, e.g. ru, en)',
      default: DEFAULT_BRIEF_LANG,
    })
    .option('ollama-models', {
      type: 'string',
      description: 'Ollama models for brief generation (comma-separated)',
      default: DEFAULT_OLLAMA_MODELS,
    })
    .option('ollama-url', {
      type: 'string',
      description: 'Ollama base URL',
      default: DEFAULT_OLLAMA_BASE_URL,
    })
    .option('verbose', {
      alias: 'v',
      type: 'boolean',
      description: 'Verbose log output (no task list UI)',
      default: false,
    })
    .option('force', {
      alias: 'f',
      type: 'boolean',
      description: 'Force regeneration of existing files',
      default: false,
    })
    .option('rerender', {
      type: 'boolean',
      description: 'Re-render existing briefs (MD/HTML) from their JSON without calling the LLM',
      default: false,
    })
    .option('retries', {
      type: 'number',
      description: 'Retries when the LLM returns invalid JSON',
      default: DEFAULT_MAX_PARSE_RETRIES,
    })
    .help()
    .alias('help', 'h')
    .version(false)
    .parseSync();

  return {
    inputPath: (argv._[0] as string) || __dirname,
    outputDir: argv.outputDir as string | undefined,
    model: argv.model as string,
    modelPath: argv.modelPath as string | undefined,
    language: argv.language as string,
    threads: argv.threads as number | undefined,
    frames: argv.frames as boolean,
    brief: argv.brief as boolean,
    briefStyle: argv.briefStyle as BriefStyle,
    briefLang: argv.briefLang as string,
    ollamaModels: argv.ollamaModels as string,
    ollamaBaseUrl: argv.ollamaUrl as string,
    verbose: argv.verbose as boolean,
    force: argv.force as boolean,
    rerender: argv.rerender as boolean,
    retries: argv.retries as number,
  };
}

async function processFile(
  fileInfo: FileInfo,
  inputBasePath: string,
  outputDir: string,
  modelPath: string,
  opts: CliOptions,
  timing: TimingTracker,
): Promise<void> {
  const resolvedModel = resolveModelAlias(opts.model);
  timing.incrementFiles();

  // Determine source file and mp3 path
  const ext = fileInfo.hasMov ? '.mov' : '.mp3';
  const sourceFile = join(inputBasePath, `${fileInfo.name}${ext}`);
  const mp3File = join(outputDir, `${fileInfo.name}.mp3`);

  log.debug(`[${fileInfo.name}] Processing`);

  // Convert MOV → MP3 if needed
  if (fileInfo.hasMov && (opts.force || !(await fileExists(mp3File)))) {
    const result = await convertToMp3(sourceFile, mp3File);
    timing.addFfmpeg(result.elapsed);
  } else if (fileInfo.hasMov) {
    log.debug('  => MP3 exists, skipped');
  }

  // Extract frames from MOV if needed
  let frameFiles: string[] = [];
  if (fileInfo.hasMov && opts.frames) {
    const framesResult = await extractFrames(sourceFile, outputDir, fileInfo.name);
    frameFiles = framesResult.frameFiles;
  }

  // Detect language if needed
  let language = opts.language;
  const txtFile = join(outputDir, `${fileInfo.name}.${resolvedModel}.txt`);
  if (language === 'auto' && (opts.force || !(await fileExists(txtFile)))) {
    let actualMp3ForDetect = mp3File;
    if (!(await fileExists(actualMp3ForDetect))) {
      const mp3InInput = join(inputBasePath, `${fileInfo.name}.mp3`);
      if (await fileExists(mp3InInput)) {
        actualMp3ForDetect = mp3InInput;
      }
    }

    const detection = await detectLanguage(actualMp3ForDetect, modelPath, opts.threads);
    language = detection.language;
    log.debug(
      `Detected language: ${getLangName(language)} (${language}) [${detection.detectionModel}, p=${detection.confidence.toFixed(2)}, ${detection.elapsed}s]`,
    );
  }

  // Transcribe MP3 → TXT if needed
  if (opts.force || !(await fileExists(txtFile))) {
    // Find the MP3 file (could be in input or output dir)
    let actualMp3 = mp3File;
    if (!(await fileExists(actualMp3))) {
      const mp3InInput = join(inputBasePath, `${fileInfo.name}.mp3`);
      if (await fileExists(mp3InInput)) {
        actualMp3 = mp3InInput;
      }
    }

    const result = await transcribeWithWhisper(
      actualMp3,
      outputDir,
      modelPath,
      fileInfo.name,
      language,
      resolvedModel,
      opts.threads,
    );
    timing.addWhisper(result.elapsed);
  } else {
    log.debug('  => TXT exists, skipped');
  }

  // Generate brief if enabled — run for each ollama model
  if (opts.brief) {
    const models = parseOllamaModels(opts.ollamaModels);
    for (const ollamaModel of models) {
      const briefResult = await generateBrief(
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
        undefined,
        opts.force,
        null,
        opts.retries,
        opts.rerender,
      );
      if (!('skipped' in briefResult)) {
        timing.addOllama(briefResult.elapsed);
      }
    }
  }
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return s > 0 ? `${m}m ${s}s` : `${m}m`;
  }
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (m === 0 && s === 0) return `${h}h`;
  if (s === 0) return `${h}h ${m}m`;
  if (m === 0) return `${h}h ${s}s`;
  return `${h}h ${m}m ${s}s`;
}

async function main(): Promise<void> {
  const opts = parseArgs();
  const resolvedModel = resolveModelAlias(opts.model);

  // Resolve model path
  const useVerbose = opts.verbose || !process.stdout.isTTY;
  const modelPath = await resolveModelPath(opts.model, opts.modelPath, !useVerbose);

  // Discover files
  const inputStats = await stat(opts.inputPath);
  const outputDir =
    opts.outputDir || (inputStats.isFile() ? dirname(opts.inputPath) : opts.inputPath);
  const { files: rawFiles, basePath: inputBasePath } = await discoverFiles(opts.inputPath);

  if (rawFiles.length === 0) {
    log.error('No .mov or .mp3 files found', { inputPath: opts.inputPath });
    return;
  }

  // Get file statuses
  const files = await getFilesStatus(rawFiles, inputBasePath, outputDir, resolvedModel, {
    brief: opts.brief,
    force: opts.force,
    ollamaModels: opts.brief ? parseOllamaModels(opts.ollamaModels) : undefined,
  });
  if (files.length === 0) {
    log.error('No files to process', { inputPath: opts.inputPath });
    return;
  }

  // Sort in reverse order by name
  files.sort((a, b) => b.name.localeCompare(a.name));

  const toProcess = files.filter((f) => f.needsProcessing);

  // Process MOV files first (full pipeline), then MP3-only
  const movFiles = toProcess.filter((f) => f.hasMov);
  const mp3Only = toProcess.filter((f) => !f.hasMov && f.hasMp3);
  const orderedFiles = [...movFiles, ...mp3Only];

  if (useVerbose) {
    // Verbose mode — original log-based output
    log.debug(`Using model: ${resolvedModel} (${modelPath})`);
    log.debug(
      `Starting transcription: ${opts.inputPath} → ${outputDir} [model: ${resolvedModel}, lang: ${opts.language}]`,
    );
    for (const file of files) {
      const status = [];
      if (file.hasMov) status.push('MOV');
      if (file.hasMp3) status.push('MP3');
      if (file.hasTxt) status.push('TXT');
      if (file.hasBrief) status.push('BRIEF');
      const statusStr = status.length > 0 ? ` [${status.join(', ')}]` : '';
      const actionsStr =
        file.actions.length > 0 ? ` → ${file.actions.join(', ')}` : ' → skip (already done)';
      log.debug(`   - ${file.name}${statusStr}${actionsStr}`);
    }

    const timing = new TimingTracker();
    for (const fileInfo of orderedFiles) {
      await processFile(fileInfo, inputBasePath, outputDir, modelPath, opts, timing);
    }

    // Generate index files
    if (opts.brief) {
      const indexResult = await generateIndex(outputDir);
      if (indexResult.count > 0) {
        log.debug(`  => Index generated: ${indexResult.count} briefs`);
      }
    }

    const summary = timing.getSummary(rawFiles.length, resolvedModel);
    log.debug('=== Summary ===');
    log.debug(`rawFiles: ${summary.rawFiles}`);
    log.debug(`files: ${summary.filesProcessed}`);
    log.debug(`model: ${summary.model}`);
    log.debug(`ffmpeg: ${summary.ffmpegSeconds}s`);
    log.debug(`whisper: ${summary.whisperSeconds}s`);
    log.debug(`ollama: ${summary.ollamaSeconds}s`);
    log.debug(`total: ${summary.totalSeconds}s`);
  } else {
    // Task list UI mode
    const timing = new TimingTracker();
    const tasks = buildTaskList(orderedFiles, inputBasePath, outputDir, modelPath, opts, timing);
    await tasks.run({ frameFiles: {}, spriteSheets: {}, detectedLanguages: {} });

    // Footer
    const summary = timing.getSummary(rawFiles.length, resolvedModel);
    const skipped = files.length - orderedFiles.length;
    const parts = [green(`Done in ${formatDuration(summary.totalSeconds)}`)];
    if (orderedFiles.length > 0) parts.push(`${dim('processed:')} ${orderedFiles.length}`);
    if (skipped > 0) parts.push(`${dim('skipped:')} ${skipped}`);
    if (summary.ffmpegSeconds > 0)
      parts.push(`${dim('ffmpeg:')} ${formatDuration(summary.ffmpegSeconds)}`);
    if (summary.whisperSeconds > 0)
      parts.push(`${dim('whisper:')} ${formatDuration(summary.whisperSeconds)}`);
    if (summary.ollamaSeconds > 0)
      parts.push(`${dim('ollama:')} ${formatDuration(summary.ollamaSeconds)}`);
    console.log('');
    console.log(`  ${dim('─'.repeat(50))}`);
    console.log(`  ${parts.join(dim('  ·  '))}`);
    console.log('');
  }
}

const cliArgs = hideBin(process.argv);

function failToStderr(error: unknown): never {
  process.stderr.write(`brfly: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}

if (isQuickTextCommand(cliArgs)) {
  // stdout carries only the transcript, so errors go to stderr
  runQuickText(parseQuickTextArgs(cliArgs)).catch(failToStderr);
} else if (isModelCommand(cliArgs)) {
  runModelCommand(cliArgs).catch(failToStderr);
} else if (isServeCommand(cliArgs)) {
  runServe(parseServeArgs(cliArgs)).catch(failToStderr);
} else if (isMcpCommand(cliArgs)) {
  // stdout belongs to the MCP protocol
  runMcp(parseMcpArgs(cliArgs)).catch(failToStderr);
} else if (isVoicesCommand(cliArgs)) {
  runVoicesCommand(cliArgs).catch(failToStderr);
} else if (isDaemonCommand(cliArgs)) {
  runDaemonCommand(cliArgs)
    .then((code) => process.exit(code))
    .catch(failToStderr);
} else {
  main().catch((error) => {
    log.error('Fatal error', { error });
    process.exit(1);
  });
}

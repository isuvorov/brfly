# Project Guidelines

> **This file contains project documentation for developers.** For AI assistant instructions see [CLAUDE.md](../CLAUDE.md).

Guidelines for brfly — CLI tool to transcribe MOV/MP3 files to text using whisper.cpp with GPU acceleration.

Using modern TypeScript tooling for 2026.

**Important:**
- Update this file after large project changes
- Run `bun run test` after each code change

## Stack

| Tool            | Choice                | Notes                          |
|-----------------|-----------------------|--------------------------------|
| Runtime         | Bun                  | Primary runtime and test runner |
| Package Manager | bun                  | `bun install`, `bun add`      |
| Language        | TypeScript 5+        | Strict mode                   |
| Module System   | ESM (bundler)        | `"type": "module"` in package.json |
| Build           | bun build            | `bun build → dist/`           |
| Testing         | bun:test             | Built-in Bun test runner      |

### External Dependencies (System)

| Tool          | Purpose                        | Install                        |
|---------------|--------------------------------|--------------------------------|
| ffmpeg        | MOV → MP3 conversion          | `brew install ffmpeg`          |
| whisper-cli   | MP3 → TXT transcription (GPU) | `brew install whisper-cpp`     |
| GGML model    | Whisper model file (.bin)      | `whisper-cli --model large-v3 --download-model` |

## Project Structure

### Filesystem

| Folder / File         | Purpose                                  |
|-----------------------|------------------------------------------|
| `src/`                | CLI source code                          |
| `tests/`              | Unit and integration tests               |
| `dist/`               | Build output (bun build)                 |
| `docs/`               | Documentation and guidelines             |
| `transcribe.js`       | Legacy standalone script (pre-refactor)  |
| `transcribe.sh`       | Legacy shell script (pre-refactor)       |
| `tsconfig.json`       | TypeScript config                        |
| `package.json`        | Scripts, dependencies                    |

```
project/
├── src/
│   ├── index.ts        # CLI entry point (yargs + orchestration)
│   ├── types.ts        # TypeScript type definitions
│   ├── config.ts       # Constants, model mappings, defaults
│   ├── logger.ts       # Logger (re-export @lsk4/log)
│   ├── files.ts        # File discovery and status tracking
│   ├── model.ts        # Whisper model path resolution (batch mode)
│   ├── registry.ts     # Model catalog (name:tag, aliases, URLs)
│   ├── modelStore.ts   # pull / rm / list models on disk
│   ├── modelsCli.ts    # `brfly pull`, `brfly list`, `brfly rm`
│   ├── convert.ts      # FFmpeg: MOV → MP3
│   ├── transcribe.ts   # whisper-cli: MP3 → TXT (GPU Metal)
│   ├── quickText.ts    # `brfly t`: quick voice-to-text to stdout
│   ├── gigaam.ts       # GigaAM v4 + Silero VAD via sherpa-onnx-node
│   └── timing.ts       # Performance tracking
├── tests/
│   ├── helpers.ts           # Test utilities (paths, constants)
│   ├── config.test.ts       # Tests for config functions
│   ├── model.test.ts        # Tests for model resolution
│   ├── files.test.ts        # Tests for file discovery
│   ├── convert.test.ts      # Tests for FFmpeg conversion
│   ├── transcribe.test.ts   # Tests for whisper transcription
│   └── integration.test.ts  # Full pipeline E2E test
├── docs/
│   ├── guideline.md    # Project guidelines (this file)
│   └── logo.png        # Project logo
├── CLAUDE.md
├── tsconfig.json
└── package.json
```

### `src/` Structure

| File              | Purpose                                                        |
|-------------------|----------------------------------------------------------------|
| `index.ts`        | CLI entry point — yargs argument parsing, orchestration loop   |
| `types.ts`        | Type definitions: FileInfo, CliOptions, ConvertResult, TranscribeResult, TimingSummary |
| `config.ts`       | Constants (SUPPORTED_EXTENSIONS, MODEL_ALIASES, MODEL_SEARCH_DIRS), resolveModelAlias, getModelFileName, resolveDataHome/resolveSpeechModelsDir (XDG paths) |
| `logger.ts`       | Logger instance via @lsk4/log                                  |
| `files.ts`        | File discovery (discoverFiles), status tracking (getFilesStatus), path helpers |
| `model.ts`        | Model path resolution — searches known dirs or validates explicit path |
| `convert.ts`      | FFmpeg wrapper: MOV → MP3 conversion via execa                 |
| `transcribe.ts`   | whisper-cli wrapper: MP3 → TXT with SRT monitoring and streaming output |
| `registry.ts`     | `MODEL_CATALOG` (every pullable model), `MODEL_ALIASES`, `resolveModelName`, `getGigaamModelPaths` — pure, no I/O |
| `modelStore.ts`   | `pullModel` (curl → `.partial` → rename, archives extracted via temp dir, requirements first), `removeModel`, `listInstalledModels`, `ensureWhisperModel`, `migrateLegacyModels`, `formatSize`/`formatAge` |
| `modelsCli.ts`    | `brfly pull/list/ls/rm` subcommands (yargs), table formatting |
| `timing.ts`       | TimingTracker class for ffmpeg/whisper performance tracking     |
| `quickText.ts`    | `brfly t` subcommand: arg parsing, gigaam/whisper engines, text/SRT to stdout |
| `gigaam.ts`       | GigaAM/Parakeet model download; `createGigaamRecognizer` loads a sherpa-onnx transducer once, its `transcribe` runs ffmpeg → f32le stream → `SampleBuffer` + Silero VAD (threshold 0.3, ±0.5/0.3 s padding) → decode → `SentenceAssembler`; files ≤ 20 s skip the VAD; `transcribeWithGigaam` = load + transcribe |
| `sentences.ts`    | Pure: token timestamps → sentences (`tokensToSentences`), `SentenceAssembler` holds each piece's last sentence and re-decodes it with the next piece when the VAD cut it (gap ≤ 0.5 s) or it is unfinished (gap ≤ 1.5 s); carry ≤ 8 s, sentence ≤ 30 s |
| `sampleBuffer.ts` | Recent PCM by absolute sample index (chunk list, last 60 s) for re-decoding |
| `llmCorrect.ts`   | Precise tier: numbered lines → OpenAI-compatible chat API → same lines corrected (timing kept); `resolvePreciseConfig` (flags / `BRFLY_LLM_*`), `createLlmRefiner` |
| `whisperSegments.ts` | whisper-cli (optional `--vad`, `--no-gpu`) → timed segments; used by the benchmark |
| `format.ts`       | Transcript formatting shared by `brfly t` and `brfly serve`: `phraseSeparator`, `segmentsToText`, SRT/VTT |
| `serve.ts`        | `brfly serve` subcommand: args, attach to a running twin, banner (TTY) or event lines (log file), SIGTERM/SIGINT → `stopped` |
| `mcp.ts` (commands) | `brfly mcp`: MCP over stdio, model loaded lazily |
| `daemon.ts` (commands) | `brfly daemon [up\|install\|uninstall\|start\|stop\|restart\|status\|logs]`, `brfly logs`; report formatting |
| `speechService.ts` | The one place a long-lived process recognizes: queue, variants (`gigaam-precise`), cancellation by `AbortSignal`, counters for /health, /metrics, `status` |
| `runtime.ts`      | `createServiceFromSetup`: pull + load the model (or lazily), add the precise variant |
| `mcpServer.ts`    | MCP tools `transcribe` (path/url, progress notifications), `list_models`, `status`; `resolveLocalFile`, `downloadToFile` |
| `mcpHttp.ts`      | MCP over streamable HTTP, stateless; `/mcp/auth/<key>`; CORS; logs when the stream ends |
| `audioAnalysis.ts` | Second streamed ffmpeg pass: CAM++ voice fingerprint per sentence (0.5–20 s), CED tags per 5 s window (hop 2.5 s); `ensureAnalyzerModels`, `createAudioAnalyzer` |
| `speakers.ts`     | Pure: `clusterVoices` (windowed + global agglomeration on centroids, small dissimilar clusters kept as people, S-numbering by first appearance), `nameSpeakers`, `labelSegments` |
| `soundEvents.ts`  | Pure: AudioSet class → transcript label with min score/length, `mergeSoundEvents`, singing suppresses music |
| `voices.ts` (stt) | `voices.json`: load/save, `addVoice` (seconds-weighted mean), `removeVoice`; bound to the speaker model |
| `voices.ts` (commands) | `brfly voices [list\|add\|rm]`; `add` reproduces `brfly t`'s labels so `--speaker S1` means what the user saw |
| `analysisArgs.ts` | `--speakers auto\|N`, `--no-speakers`, `--events`; `parseSpeakers`/`parseFlag` also for form fields |
| `metrics.ts`      | Prometheus text for `/metrics` (no client library) |
| `logger.ts` (server) | stderr only: request lines, redrawn request box (TTY), event lines, `logError`, key masking, `FORCE_COLOR`/`NO_COLOR` |
| `banner.ts`       | Startup banner: URLs, key, Claude Code / MCP / LiteLLM snippets (terminal only) |
| `errors.ts`, `guards.ts` (server) | `errorMessage`/`formatError` for anything thrown; process guards so a stray error never kills the server |
| `daemon/paths.ts`, `plist.ts`, `launchctl.ts`, `ops.ts`, `logs.ts`, `launcher.ts` | launchd agent: paths (logs under XDG data), plist + baked env, launchctl wrappers, install/up/status/restart, `tail -F`; `launcher.ts` builds and signs brfly.app so Login Items shows brfly, not node |
| `settings/schema.ts`, `load.ts`, `autoload.ts` | `~/.config/brfly/config.json` → env (flag > env > file), zod-validated, imported first by `cli.ts` |
| `preciseArgs.ts`  | `--llm-url/--llm-model/--llm-key/--dict` shared by `brfly t` and `brfly serve` |
| `transcriptionServer.ts` | `createTranscriptionHandler` (Web Request → Response: OpenAI audio API, `/mcp`, `/health`, `/__up/*`, `/metrics`) and `startTranscriptionServer` (node:http, streamed responses, client-abort → `request.signal`) |

### Test Structure

| File                    | What it tests                                          |
|-------------------------|--------------------------------------------------------|
| `config.test.ts`        | resolveModelAlias, getModelFileName, constants         |
| `model.test.ts`         | resolveModelPath (explicit, search, missing)           |
| `files.test.ts`         | isSupportedExtension, formatPathForLog, discoverFiles, getFilesStatus |
| `convert.test.ts`       | FFmpeg MOV → MP3 conversion (requires ffmpeg + test .mov file) |
| `transcribe.test.ts`    | whisper-cli transcription (requires whisper-cli + test model) |
| `integration.test.ts`   | Full pipeline MOV → MP3 → TXT via CLI, skip-on-rerun  |
| `registry.test.ts`      | Name resolution, aliases, catalog consistency, model paths |
| `modelStore.test.ts`    | pull/rm/list via `file://` URLs (no network), legacy migration, size/age formatting |
| `modelsCli.test.ts`     | Subcommand detection, tables, CLI errors |
| `serve.test.ts`         | `brfly serve` args/log lines; handler formats, auth, limits, errors, one-at-a-time queue on a fake transcriber; real HTTP; GigaAM over HTTP (skipped without the model) |
| `speechService.test.ts` | Queue order, variants, cancellation (queued and running), failure counters, Prometheus rendering |
| `mcp.test.ts`           | MCP tools over an in-memory transport (progress, url download limits, bad input) and over real HTTP (Bearer, `/mcp/auth/<key>`, 405, CORS, request log after the stream) |
| `daemon.test.ts`        | Paths, plist and baked env, launchctl output, `planUp`, tail args, `brfly daemon` args and report |
| `settings.test.ts`      | Config path, key → env mapping, precedence, validation, permission warning |
| `speakers.test.ts`      | Clustering (main, minor, folded voices; fixed count), naming, labels, sound event merging, text/SRT/VTT with speakers and events, args, voice library |
| `logger.test.ts`        | Request/event lines, key masking, banner snippets (MCP config, LiteLLM model_list) |
| `sentences.test.ts`     | Sentence splitting, carry/join decisions, `SentenceAssembler`, `SampleBuffer` — no model |
| `llmCorrect.test.ts`    | Prompt, reply parsing, batching, config resolution on a fake chat API |
| `whisperSegments.test.ts` | whisper SRT parsing, whisper-cli args |
| `benchWer.test.ts`      | Russian number spelling, WER normalization (bench/wer.ts) |
| `quickText.test.ts`     | `brfly t` args/SRT helpers; phraseSeparator; GigaAM E2E on `tests/fixtures/speech-ru.ogg` (skipped if models are not downloaded; point `BRFLY_MODELS_DIR` at them) |

## Commands

```bash
# Run
bun run start /path/to/media/     # Run transcription
bun run start /path/to/file.mov   # Transcribe single file
bun run start /path/ -m large -l ru  # Specify model and language
bun run start t voice.ogg         # Quick voice-to-text → stdout
bun run start pull gigaam         # Download a model (also: list [-a], rm)
bun run start serve               # server: OpenAI API + MCP + /health + /metrics
bun run start mcp                 # MCP over stdio
bun run start daemon status       # launchd agent (macOS)

# Build
bun run build                     # Build CLI (bun build → dist/)

# Testing
bun run test                      # Run all unit and integration tests
bun run bench                     # WER (Golos) + speed (long file), see docs/benchmarks.md
```

## TypeScript

Using TypeScript 5+ with strict mode enabled.

**tsconfig.json:**
- `target: ESNext`
- `module: ESNext`
- `moduleResolution: bundler`
- `strict: true`
- `skipLibCheck: true`
- `rootDir: src/`
- `outDir: dist/`
- `declaration: true` (generates `.d.ts`)
- `types: ["bun-types"]`

## CLI Interface

```
transcribe [path] [options]
```

| Option | Alias | Default | Description |
|--------|-------|---------|-------------|
| `--model` | `-m` | `large` | Model name: tiny, base, small, medium, large |
| `--model-path` | | | Explicit path to .bin model file |
| `--language` | `-l` | `ru` | Language code (ISO 639-1) |
| `--output-dir` | `-o` | same as input | Output directory |
| `--threads` | `-t` | auto | Number of CPU threads |

## Pipeline

1. **Discover** — finds `.mov` and `.mp3` files in the input path
2. **Status check** — skips already processed files (existing `.mp3` / `.txt`)
3. **Convert** — MOV → MP3 via ffmpeg (execa)
4. **Transcribe** — MP3 → TXT via whisper-cli (GPU Metal acceleration)
5. **Monitor** — SRT output is incrementally copied to `.txt` during transcription

Output files: `{name}.{model}.txt` (e.g., `recording.large-v3.txt`)

## Quick Voice-to-Text (`brfly t`)

`brfly t <file...>` / `brfly text <file...>` — a separate entry path chosen in `index.ts` before the batch CLI is parsed, so the batch mode is untouched (an existing path named `t`/`text` still goes to batch mode).

- **gigaam** (default): `ffmpeg` decodes any input to 16 kHz mono float32 on a pipe → Silero VAD (silence ≥ 1 s, phrase ≤ 20 s) → GigaAM v4 punct transducer (`sherpa-onnx-node`, CPU, ru+en, outputs punctuation and capitalization). Phrases are printed as soon as they're decoded, joined with spaces; a new paragraph starts after a pause ≥ 0.5 s that follows a finished sentence (`SENTENCE_PARAGRAPH_PAUSE_SECONDS`) or after any pause ≥ 2 s (`PARAGRAPH_PAUSE_SECONDS`). VAD splits at the 20 s limit leave ~0.07 s gaps, so they never break a paragraph. Longer VAD phrases give the model more context and noticeably better punctuation.
- **whisper**: ffmpeg → temp WAV → `whisper-cli --output-srt` → text/SRT; temp dir is removed.
- `-m` takes any speech model from the registry (`gigaam`, `gigaam:v2`, `whisper:small`, …); it is resolved once and pulled if missing before the first file.
- Models are downloaded on first use from sherpa-onnx GitHub releases (GigaAM, VAD) or Hugging Face (whisper) into `BRFLY_MODELS_DIR` (default `$XDG_DATA_HOME/brfly/models`, i.e. `~/.local/share/brfly/models`). Models are persistent user data, so they follow the XDG data dir like other tools — never `~/.cache`. A pre-existing `~/.cache/brfly/models` is moved there once (`migrateLegacyModels`).
- `sherpa-onnx-node` is a native addon: it is imported lazily and marked `--external` in the build.
- stdout carries only the transcript; notices and errors go to stderr.

## Transcription Server (`brfly serve`), MCP, daemon

The full guide (endpoints, MCP setup, daemon, logs, metrics, config file, LiteLLM) is [docs/server.md](server.md). Routed in `cli.ts` like `brfly t` (an existing path named `serve`/`mcp`/`daemon`/`logs` keeps batch mode).

- Start: `createServiceFromSetup` resolves the model (GigaAM/Parakeet), pulls it if missing and loads it once; with an LLM configured `gigaam-precise` is added. `brfly mcp` does the same lazily.
- One `SpeechService` per process: the OpenAI route and both MCP transports call `service.run()` — one queue, one model, shared counters. The LLM pass of a variant runs outside the queue.
- `POST /v1/audio/transcriptions` (also without `/v1`): multipart `file` + `model`; `response_format` json/text/srt/vtt/verbose_json; text is joined exactly like `brfly t` (`segmentsToText`). The upload goes to a temp dir (only a safe extension survives from its name) and is deleted afterwards.
- Errors use the OpenAI shape `{error: {message, type}}`: 401 without the key, 413 over `--max-mb`, 400 for a missing/empty file, a bad format or audio ffmpeg cannot decode, 499 when the client left, 500 otherwise.
- `/health`, `/__up/*`, `/metrics` are open and never logged; MCP takes the key as Bearer or in `/mcp/auth/<key>`.
- `startTranscriptionServer` bridges the Web handler to `node:http` (the published bin runs under node): responses are streamed (MCP SSE), and a closed connection aborts `request.signal`, which cancels the job.

## Model Management (`brfly pull` / `list` / `rm`)

ollama-style: every model is a catalog entry in `src/registry.ts` named `name:tag` (`gigaam:v4`, `whisper:large-v3`, `silero-vad`). Short names resolve via `MODEL_ALIASES` (`gigaam` → `gigaam:v4`, `whisper` → `whisper:large-v3`, `whisper:turbo`), `name:latest` = `name`, and bare whisper sizes (`tiny`, `large`) map to `whisper:*`.

- **pull** — downloads into `BRFLY_MODELS_DIR`; `requires` (GigaAM → `silero-vad`) are pulled first; an installed model (all `files` present) is never touched, so a read-only models dir works. Archive models are `.tar.bz2` whose top-level dir equals `path`; after extraction the mtime is set to the pull time.
- **list** — installed models with disk size and age; whisper `.bin` files found in other `MODEL_SEARCH_DIRS` are listed as external with their location. `list -a` shows the whole catalog.
- **rm** — deletes only from `BRFLY_MODELS_DIR`.
- Adding a model = one catalog entry; GigaAM entries must be sherpa-onnx `nemo_transducer` exports with `encoder.int8.onnx`, `decoder.onnx`, `joiner.onnx`, `tokens.txt`.
- Command routing mirrors `brfly t`: `pull`/`list`/`ls`/`rm` are detected in `index.ts` before the batch CLI, unless a path with that name exists. Status lines go to stderr, tables to stdout.

## Whisper Model Resolution (batch mode)

Models are searched in order:
1. Explicit `--model-path` (if provided)
2. `~/.local/share/brfly/models/ggml-{model}.bin` (`BRFLY_MODELS_DIR`)
3. `~/.local/share/whisper-cpp/ggml-{model}.bin`
4. `/opt/homebrew/share/whisper-cpp/ggml-{model}.bin`

Model alias: `large` → `large-v3`

## Dependencies

### Runtime
- `@lsk4/log` — JSON-compatible logger (pino-style), used for console output
- `execa` — Process execution for ffmpeg and whisper-cli
- `yargs` — CLI argument parsing
- `sherpa-onnx-node` — GigaAM v4 + Silero VAD inference for `brfly t` (native addon, CPU)
- `@modelcontextprotocol/sdk` — MCP server (stdio and streamable HTTP)
- `zod` — MCP tool schemas and `config.json` validation

### Dev
- `typescript` — TypeScript compiler
- `bun-types` — Bun type definitions
- `@types/node`, `@types/yargs` — Type definitions

## Testing Notes

Tests require system-level tools:
- **ffmpeg** must be installed and in PATH
- **whisper-cli** must be installed and in PATH
- Test model file at `/opt/homebrew/share/whisper-cpp/for-tests-ggml-tiny.bin`
- Test media file: `tests/assets/2026-01-27 11-43-21.mov`

Integration tests have long timeouts (up to 120s) because they run actual ffmpeg/whisper processes.

# CLAUDE.md

## Project

brfly — CLI tool to transcribe MOV/MP3 files to text using whisper.cpp with GPU acceleration (Metal on macOS).

For detailed project documentation see [docs/guideline.md](docs/guideline.md).

## Quick Reference

```bash
bun run start /path/to/media/      # Run transcription
bun run start t voice.ogg          # Quick voice-to-text → stdout (GigaAM)
bun run start pull gigaam          # Model management: pull / list [-a] / rm
bun run start serve                # one process: OpenAI /v1/audio/transcriptions + MCP /mcp + /health + /metrics
bun run start mcp                  # MCP over stdio (model loads on the first call)
bun run start daemon status        # launchd agent (macOS): up / install / status / restart / logs
bun run start voices add Игорь call.mp3 --speaker S1   # voice library: names instead of S1/S2
bun run build                       # tsdown → lib/ (bin: lib/cli.js, API: lib/index.js)
bun run test                        # lint + types + unit + size-limit
bun run bench                       # WER on Golos + speed per engine → docs/benchmarks.md
bun run fix                         # biome autofix
bun run build:icon                  # assets/AppIcon.icns (brfly.app launcher icon) from docs/logo.png
```

## Rules

- Use bun as the package manager (`bun install`, `bun add`)
- Use bun:test for tests, `bun run test` to run
- Use TypeScript strict mode, ESM modules
- Use `.js` extensions in imports (e.g., `'./config.js'`)
- External tools: `ffmpeg` for conversion, `whisper-cli` for transcription; `brfly t` uses GigaAM v4 (punctuation, ru+en) via `sherpa-onnx-node` (CPU)
- Every downloadable model is declared in `src/models/registry.ts` (`MODEL_CATALOG`, ollama-style `name:tag`); download/remove/list logic lives in `src/models/modelStore.ts` — never download models anywhere else
- Models and other persistent data live under `$XDG_DATA_HOME/brfly` (`~/.local/share/brfly`), never in `~/.cache`
- `brfly t` writes only the transcript to stdout — status/errors go to stderr (the logger prints to stdout)
- Structure: only entry points (`index.ts` = public API, `cli.ts` = CLI) plus `config.ts`/`types.ts` in `src/` root; everything else in subdirs (`stt/`, `models/`, `media/`, `brief/`, `commands/`, `server/`, `daemon/`, `settings/`, `ui/`, `utils/`)
- A long-lived process loads GigaAM once with `createGigaamRecognizer`; `transcribeWithGigaam` reloads the model on every call
- `brfly serve` follows the OpenAI audio API (paths, multipart fields, error shape) so LiteLLM can proxy it; the handler in `src/server/` takes a `SpeechService` (or a `SpeechTranscriber`) and is tested without a model
- **Every interface goes through `SpeechService.run()`** (`src/server/speechService.ts`): the OpenAI route, MCP over HTTP and MCP over stdio share one model, one queue and one set of counters. Never call a recognizer directly from a route or a tool
- MCP tools live once in `src/server/mcpServer.ts` for both transports; MCP over HTTP is stateless (a server per POST), `GET /mcp` answers 405 on purpose
- Under `brfly mcp` stdout is the protocol: a long-lived process prints only to stderr (`src/server/logger.ts`, never `console.log`)
- `/health`, `/__up/*`, `/metrics` are open and never logged (monitors poll them); `pid`/`logs` in `/health` only for a caller with the key. A key never reaches a log line — the banner with the key is terminal-only
- A streamed answer (MCP) is logged when its stream ends (`ctx.defer()` in the handler), not when the handler returns
- A job whose caller went away is cancelled (`request.signal` → `SpeechJob.signal`): LiteLLM's fallback must not leave the M1 busy with an answer nobody reads
- `import './settings/autoload.js'` stays the first import of `cli.ts`: `config.ts` reads env at import time, and `~/.config/brfly/config.json` must be in the env before that. Never import settings from `index.ts` — a library must not read `~/.config`
- Speakers and sound events are a second streamed pass (`src/stt/audioAnalysis.ts`) after recognition; clustering, naming and event merging are pure (`speakers.ts`, `soundEvents.ts`) and tested without models. They are extras: a missing model or no network must never cost the transcript (warn and go on)
- Speaker labels: `S1`… by first appearance, names from `voices.json`; a recording with one unnamed voice gets no labels. Never change `clusterVoices` thresholds without re-checking a real multi-speaker recording
- New setting = a key in `src/settings/schema.ts` **and** its env var in `toEnvironment()`; code keeps reading env
- `brfly daemon` runs through the brfly.app launcher (`src/daemon/launcher.ts`, copied from awesome-things): Login Items shows its name and icon only with a Team-ID signature (Apple Development / Developer ID), never ad-hoc. Rebuild it only when `launcherFingerprint()` changes — each rebuild is a new signature and new privacy prompts
- `brfly daemon` (launchd): the plist pins the key and is `chmod 600`; launchd gives a job no PATH, so `collectEnvironment()` bakes it in. Installing/starting the daemon is the user's step, not the agent's (the sandbox cannot write `~/Library/LaunchAgents` anyway)
- The published CLI runs under node: use `node:http`, not `Bun.serve`, in `src/` (Bun APIs are fine in tests)
- Tests that need ffmpeg / whisper-cli / a model skip themselves when those are missing (CI has none); locally whisper tests use `ggml-tiny.bin` from `brfly pull whisper:tiny` or `BRFLY_TEST_MODEL`
- Never commit real recordings or screen captures — test media is synthetic (`tests/assets/sample.mov`, `tests/fixtures/speech-ru.ogg`)
- Use `@lsk4/log` for logging, never raw console.log (except whisper stdout streaming); servers log through `src/server/logger.ts` (stderr)
- Keep functions pure where possible, side effects isolated in dedicated modules
- Run `bun run test` after each code change

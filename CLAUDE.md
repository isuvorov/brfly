# CLAUDE.md

## Project

brfly — CLI tool to transcribe MOV/MP3 files to text using whisper.cpp with GPU acceleration (Metal on macOS).

For detailed project documentation see [docs/guideline.md](docs/guideline.md).

## Quick Reference

```bash
bun run start /path/to/media/      # Run transcription
bun run start t voice.ogg          # Quick voice-to-text → stdout (GigaAM)
bun run start pull gigaam          # Model management: pull / list [-a] / rm
bun run start serve                # OpenAI-compatible /v1/audio/transcriptions (LiteLLM)
bun run build                       # tsdown → lib/ (bin: lib/cli.js, API: lib/index.js)
bun run test                        # lint + types + unit + size-limit
bun run fix                         # biome autofix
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
- Structure: only entry points (`index.ts` = public API, `cli.ts` = CLI) plus `config.ts`/`types.ts` in `src/` root; everything else in subdirs (`stt/`, `models/`, `media/`, `brief/`, `commands/`, `server/`, `ui/`, `utils/`)
- A long-lived process loads GigaAM once with `createGigaamRecognizer`; `transcribeWithGigaam` reloads the model on every call
- `brfly serve` follows the OpenAI audio API (paths, multipart fields, error shape) so LiteLLM can proxy it; the handler in `src/server/` takes a `SpeechTranscriber` and is tested without a model
- The published CLI runs under node: use `node:http`, not `Bun.serve`, in `src/` (Bun APIs are fine in tests)
- Tests that need ffmpeg / whisper-cli / a model skip themselves when those are missing (CI has none); locally whisper tests use `ggml-tiny.bin` from `brfly pull whisper:tiny` or `BRFLY_TEST_MODEL`
- Never commit real recordings or screen captures — test media is synthetic (`tests/assets/sample.mov`, `tests/fixtures/speech-ru.ogg`)
- Use `@lsk4/log` for logging, never raw console.log (except whisper stdout streaming)
- Keep functions pure where possible, side effects isolated in dedicated modules
- Run `bun run test` after each code change

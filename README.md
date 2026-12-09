# 🦋 brfly

[![LSK.js](https://github.com/lskjs/presets/raw/main/docs/badge.svg)](https://github.com/lskjs)
[![NPM version](https://badgen.net/npm/v/brfly)](https://www.npmjs.com/package/brfly)
[![Tests](https://github.com/isuvorov/brfly/actions/workflows/release.yml/badge.svg)](https://github.com/isuvorov/brfly/actions/workflows/release.yml)
[![TypeScript + ESM](https://img.shields.io/badge/TypeScript-Ready-brightgreen.svg)](https://www.typescriptlang.org/)
[![Install size](https://packagephobia.now.sh/badge?p=brfly)](https://packagephobia.now.sh/result?p=brfly)
[![Bundle size](https://img.shields.io/bundlephobia/minzip/brfly.svg)](https://bundlephobia.com/result?p=brfly)
[![License](https://badgen.net//github/license/isuvorov/brfly)](https://github.com/isuvorov/brfly/blob/master/LICENSE)
[![Ask me in Telegram](https://img.shields.io/badge/Ask%20me%20in-Telegram-0088CC.svg)](https://t.me/isuvorov)


<div align="center">
  <p><strong>CLI tool for transcribing MOV/MP3 files using whisper.cpp with GPU acceleration</strong></p>
</div>

<img src="./docs/logo.png" align="right" width="200" height="200" />


**🚀 Fast**: GPU-accelerated transcription with Metal on macOS <br/>
**🎯 Smart**: Automatic file discovery and status tracking <br/>
**💪 Flexible**: Support for multiple Whisper models (tiny → large) <br/>
**📁 Batch Processing**: Process entire directories at once <br/>
**🔄 Resumable**: Skips already processed files automatically <br/>
**📦 Zero Config**: Works out of the box with sensible defaults <br/>

```bash
# Transcribe all files in a directory
brfly /path/to/media/

# Transcribe a single file  
brfly /path/to/file.mov

# Specify model and language
brfly /path/to/media/ -m large -l ru
```


## Features

- Transcribe MOV and MP3 files to text using [whisper.cpp](https://github.com/ggerganov/whisper.cpp)
- GPU acceleration via Metal on macOS
- Automatic MOV → MP3 conversion via ffmpeg
- Smart file discovery with status tracking
- Multiple model support (tiny, base, small, medium, large)
- Real-time progress monitoring during transcription
- Configurable output directory and naming

## Requirements

- [bun](https://bun.sh) — JavaScript runtime
- [ffmpeg](https://ffmpeg.org) — for MOV → MP3 conversion
- [whisper-cli](https://github.com/ggerganov/whisper.cpp) — for transcription
- GGML model file (e.g., `ggml-large-v3.bin`)

## Installation

```bash
npm install -g brfly
```

### From source

```bash
git clone https://github.com/isuvorov/brfly.git
cd brfly
bun install
bun run build
```

## Quick Start

```bash
# Transcribe all files in a directory
brfly /path/to/media/

# Transcribe a single file
brfly /path/to/file.mov

# Specify model and language
brfly /path/to/media/ -m large -l ru

# Use explicit model path
brfly /path/to/media/ --model-path /path/to/ggml-large-v3.bin

# Custom output directory
brfly /path/to/media/ -o /path/to/output/
```

## Quick Voice-to-Text

`brfly t <file>` (or `brfly text`) prints a transcript straight to stdout — no files are written next to the source. Any format ffmpeg can read works: Telegram `.ogg` voice messages, `.m4a`, `.wav`, `.mp4`, `.mov`.

```bash
brfly t voice.ogg               # plain text with punctuation, paragraphs split on long pauses
brfly t voice.ogg | pbcopy      # straight to the clipboard
brfly t call.m4a --srt          # SRT subtitles
brfly t a.ogg b.ogg             # several files, with ==> name <== headers
brfly t voice.ogg -m gigaam:v2  # another model, pulled on first use
brfly t talk.mp4 -m whisper -l en   # whisper-cli for non-Russian speech
```

By default it uses Sber's **GigaAM v4** (Russian + English, with punctuation and capitalization) through [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) on CPU, with Silero VAD splitting speech into phrases (pause ≥ 1 s, phrase ≤ 20 s). Phrases are joined into paragraphs; a pause after a finished sentence (or any pause of 2 s or more) starts a new one. A missing model is pulled on first use (like `ollama run`) into `~/.local/share/brfly/models/` (`$XDG_DATA_HOME/brfly/models`; override with `BRFLY_MODELS_DIR` or `--models-dir`). Models previously downloaded to `~/.cache/brfly/models/` are moved there automatically.

| Option | Alias | Default | Description |
|--------|-------|---------|-------------|
| `--model` | `-m` | `gigaam` | Any speech model from `brfly list -a`: `gigaam` (= `gigaam:v4`), `gigaam:v3`, `whisper:small`, … |
| `--model-path` | | | Explicit whisper `.bin` file (uses whisper) |
| `--srt` | | `false` | Output SRT instead of plain text |
| `--threads` | `-t` | min(8, CPUs) | CPU threads |
| `--language` | `-l` | `auto` | Language (whisper models only) |
| `--models-dir` | | `~/.local/share/brfly/models` | Model storage |

## Transcription Server (OpenAI / LiteLLM)

`brfly serve` keeps GigaAM loaded in memory and answers the OpenAI audio API, so anything that speaks it — [LiteLLM](https://docs.litellm.ai), the `openai` SDK, curl — transcribes through your machine. The model loads once at start (~1 s, ~0.5 GB RAM); then 25 s of speech takes about half a second on an M-series Mac.

```bash
brfly serve                              # http://127.0.0.1:8765, no key
brfly serve --host 0.0.0.0 --api-key s3cret   # reachable from the network, key required
```

```bash
curl http://127.0.0.1:8765/v1/audio/transcriptions \
  -H 'Authorization: Bearer s3cret' \
  -F file=@voice.ogg -F model=gigaam
# {"text":"Привет, Гриша. Как дела?"}
```

| Endpoint | |
|----------|---|
| `POST /v1/audio/transcriptions` | multipart `file` (anything ffmpeg reads) and `model` (any value — the loaded model answers); `response_format`: `json` (default), `text`, `srt`, `vtt`, `verbose_json`; errors in the OpenAI shape |
| `GET /v1/models` | the loaded model |
| `GET /health` | `{"status":"ok"}`, open without a key |

Requests are recognized one at a time; uploads go to a temp dir and are deleted right after. One log line per request goes to stderr.

| Option | Alias | Default | Description |
|--------|-------|---------|-------------|
| `--host` | | `127.0.0.1` (`BRFLY_HOST`) | Interface; `0.0.0.0` for every interface |
| `--port` | `-p` | `8765` (`BRFLY_PORT`) | Port |
| `--model` | `-m` | `gigaam` | GigaAM model, pulled on first use |
| `--api-key` | | `BRFLY_API_KEY` | Require `Authorization: Bearer <key>` |
| `--threads` | `-t` | min(8, CPUs) | CPU threads |
| `--max-mb` | | `25` | Largest upload |
| `--models-dir` | | `~/.local/share/brfly/models` | Model storage |

### Behind LiteLLM

```yaml
model_list:
  - model_name: gigaam
    litellm_params:
      model: openai/gigaam
      api_base: http://<brfly host>:8765/v1
      api_key: s3cret          # = brfly serve --api-key
    model_info:
      mode: audio_transcription
```

Clients then call LiteLLM's `/v1/audio/transcriptions` with `model: gigaam` and their LiteLLM key.

### From code

```ts
import { createGigaamRecognizer, ensureGigaamModels, startTranscriptionServer } from 'brfly';

const recognizer = await createGigaamRecognizer(await ensureGigaamModels(modelsDir), 4);
for await (const phrase of recognizer.transcribe('voice.ogg')) console.log(phrase.text);

const server = await startTranscriptionServer({
  host: '127.0.0.1', port: 8765, model: 'gigaam:v4',
  transcribe: (file) => recognizer.transcribe(file),
});
```

## Model Management

Models are managed like in ollama: `name:tag`, pulled once, stored in `~/.local/share/brfly/models/` (`BRFLY_MODELS_DIR`).

```bash
brfly pull gigaam              # download (gigaam = gigaam:v4); already installed → "up to date"
brfly pull whisper:turbo       # whisper:large-v3-turbo
brfly list                     # installed models (alias: ls)
brfly list -a                  # everything that can be pulled
brfly rm gigaam:v2             # delete
```

```
$ brfly list
NAME         SIZE     MODIFIED
gigaam:v4    248 MB   Just now
gigaam:v2    242 MB   1 year ago
silero-vad   644 KB   1 month ago
```

| Model | Size | Notes |
|-------|------|-------|
| `gigaam:v4` (`gigaam`) | 167 MB | Russian + English, punctuation — default for `brfly t` |
| `gigaam:v3` | 170 MB | Russian, punctuation |
| `gigaam:v2` | 172 MB | Russian, no punctuation |
| `whisper:tiny` … `whisper:medium` | 78 MB – 1.5 GB | any language |
| `whisper:large-v3` (`whisper`, `whisper:large`) | 3.1 GB | any language, best quality, used by batch mode |
| `whisper:large-v3-turbo` (`whisper:turbo`) | 1.6 GB | any language, fast |
| `silero-vad` | 644 KB | phrase splitting, pulled along with GigaAM |

Whisper models already installed elsewhere (Homebrew `whisper-cpp`) are picked up and shown in `brfly list` with their location; `brfly rm` leaves them alone.

## CLI Options

| Option | Alias | Default | Description |
|--------|-------|---------|-------------|
| `--model` | `-m` | `large` | Model name: tiny, base, small, medium, large |
| `--model-path` | | | Explicit path to .bin model file |
| `--language` | `-l` | `ru` | Language code (ISO 639-1) |
| `--output-dir` | `-o` | same as input | Output directory |
| `--threads` | `-t` | auto | Number of CPU threads |

## Models

whisper-cli requires GGML-format `.bin` model files. The tool searches for models in:

1. `~/.local/share/brfly/models/` (`$XDG_DATA_HOME/brfly/models`, same dir as `BRFLY_MODELS_DIR`)
2. `~/.local/share/whisper-cpp/`
3. `/opt/homebrew/share/whisper-cpp/`

Model alias: `large` → `large-v3`

### Download Models

```bash
brfly pull whisper:large-v3
```

## How It Works

1. **Discover** — finds `.mov` and `.mp3` files in the input path
2. **Status check** — skips already processed files (existing `.mp3` / `.txt`)
3. **Convert** — MOV → MP3 via ffmpeg
4. **Transcribe** — MP3 → TXT via whisper-cli (GPU Metal acceleration)
5. **Monitor** — SRT output is incrementally copied to `.txt` during transcription

Output files are named `{name}.{model}.txt` (e.g., `recording.large-v3.txt`).

## Testing

```bash
bun test
```

Test model: `/opt/homebrew/share/whisper-cpp/for-tests-ggml-tiny.bin`

## Project Structure

```
src/
  types.ts        — Interfaces and types
  config.ts       — Constants, model mappings, defaults
  logger.ts       — Logger (re-export @lsk4/log)
  files.ts        — File discovery and status tracking
  model.ts        — Whisper model path resolution (batch mode)
  registry.ts     — Model catalog: names, aliases, URLs
  modelStore.ts   — pull / rm / list on disk
  modelsCli.ts    — `brfly pull`, `brfly list`, `brfly rm`
  convertToMp3.ts — FFmpeg: MOV → MP3
  transcribe.ts   — whisper-cli: MP3 → TXT (GPU Metal)
  quickText.ts    — `brfly t`: quick voice-to-text to stdout
  serve.ts        — `brfly serve`: OpenAI-compatible transcription server
  transcriptionServer.ts — /v1/audio/transcriptions handler + node:http server
  format.ts       — transcript text / SRT / VTT formatting
  gigaam.ts       — GigaAM v4 + Silero VAD via sherpa-onnx-node
  timing.ts       — Performance tracking
  index.ts        — CLI entry point (yargs + orchestration)
tests/
  helpers.ts      — Test utilities
  *.test.ts       — Unit and integration tests
```

## Contributing

We welcome contributions! Please follow these steps:

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/amazing-feature`)
3. Make your changes and add tests
4. Ensure all tests pass (`bun test`)
5. Commit your changes (`git commit -m 'Add some amazing feature'`)
6. Push to the branch (`git push origin feature/amazing-feature`)
7. Open a Pull Request

## Resources

- [GitHub Repository](https://github.com/isuvorov/brfly)
- [NPM Package](https://www.npmjs.com/package/brfly)
- [Issues & Bug Reports](https://github.com/isuvorov/brfly/issues)
- [whisper.cpp](https://github.com/ggerganov/whisper.cpp) — underlying transcription engine

## License

MIT © [Igor Suvorov](https://github.com/isuvorov)

---

**brfly** — _Transcribe media files with ease_ 🦋

---

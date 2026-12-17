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
- `brfly t`: voice messages and calls to text with GigaAM v4 (ru + en, punctuation), sentence by sentence; `--precise` adds an LLM pass for names and terms
- Who speaks (`S1:`, `S2:` or names from your voice library, `brfly voices`), and music / laughter / applause marks
- `brfly serve`: OpenAI-compatible speech-to-text server for LiteLLM, plus MCP, `/health` and Prometheus `/metrics`
- `brfly mcp`: MCP server over stdio for Claude Code, Claude Desktop, Cursor
- `brfly daemon`: the server in the background under launchd, with log files and `brfly logs -f`
- JS/TS API: everything above is importable (`import { createSpeechService } from 'brfly'`)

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
brfly t talk.mp4 -m parakeet    # NVIDIA Parakeet v3, 25 European languages, CPU
brfly t meeting.mp4 --srt --precise --dict team.txt   # + LLM pass for names and terms
brfly t meeting.mp3 --speakers 3                      # exactly three people
brfly t voice.ogg --no-speakers --no-events           # words only, printed as they are decoded
```

By default it uses Sber's **GigaAM v4** (Russian + English, with punctuation and capitalization) through [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) on CPU, with Silero VAD finding speech in long files (a file up to 20 s is decoded whole). Output is cut into **sentences** by the model's per-token timestamps: an SRT cue is one sentence with its own start and end. When the VAD splits a phrase at its 20 s limit, or a sentence continues after a short pause, the unfinished sentence is decoded again together with the next piece, so no words are lost at the cut. Sentences are joined into paragraphs; a pause after a finished sentence (or any pause of 2 s or more) starts a new one. A missing model is pulled on first use (like `ollama run`) into `~/.local/share/brfly/models/` (`$XDG_DATA_HOME/brfly/models`; override with `BRFLY_MODELS_DIR` or `--models-dir`). Models previously downloaded to `~/.cache/brfly/models/` are moved there automatically.

| Option | Alias | Default | Description |
|--------|-------|---------|-------------|
| `--model` | `-m` | `gigaam` | Any speech model from `brfly list -a`: `gigaam` (= `gigaam:v4`), `gigaam:v3`, `whisper:small`, … |
| `--model-path` | | | Explicit whisper `.bin` file (uses whisper) |
| `--srt` | | `false` | Output SRT instead of plain text |
| `--threads` | `-t` | min(8, CPUs) | CPU threads |
| `--language` | `-l` | `auto` | Language (whisper models only) |
| `--models-dir` | | `~/.local/share/brfly/models` | Model storage |
| `--precise` | | `false` | Precise tier: GigaAM, then an LLM fixes misheard words, names and terms (below) |
| `--llm-url` | | `BRFLY_LLM_BASE_URL` | OpenAI-compatible API for `--precise`, e.g. LiteLLM `http://litellm:4000/v1` |
| `--llm-model` | | `BRFLY_LLM_MODEL` | LLM for `--precise` |
| `--llm-key` | | `BRFLY_LLM_API_KEY` | Its API key |
| `--dict` | | `BRFLY_DICTIONARY` | File with names and terms, one per line (`#` comments) |
| `--speakers` | | `auto` | Who speaks: `auto`, a number of people, or `--no-speakers` |
| `--events` | | `true` | Mark music, laughter, applause and other sounds; `--no-events` to skip |

### Who speaks, and what else is heard

`brfly t` labels speakers and marks non-speech sounds (GigaAM / Parakeet; not whisper):

```
Игорь: Запустил. Так-с, давайте, во-первых, вспомним, чё на прошлой неделе…

S2: Передаю слово дасибо за фокус и аптейт.

S3: Или мне нет, не смотрел даже ещё?
```

(a real 24-minute planning call, after `brfly voices add Игорь … --speaker S1`; sounds appear as lines of their own, e.g. `[music 0:08–0:13]`)

- **Speakers.** A voice fingerprint ([3D-Speaker CAM++](https://github.com/modelscope/3D-Speaker), 28 MB, pulled on first use) for every recognized sentence, clustered over the whole recording: speakers change only at sentence boundaries and are numbered `S1`, `S2`… in order of appearance. A recording with one voice gets no labels. How long each one spoke is printed to stderr. On a 24-minute meeting with three people (one of them said three short sentences) all three were found; it costs ~6 s on an M1 Max.
- **Names.** `brfly voices add Игорь meeting.mp3 --speaker S1` stores the voice that was S1 in that recording; from then on it is `Игорь:` everywhere: `brfly t`, the server, MCP. `add` again with the same name and another recording makes the voice steadier; `brfly voices` lists them, `brfly voices rm` forgets one. The library is `~/.local/share/brfly/voices.json` (`BRFLY_VOICES_FILE`).
- **Sounds.** [CED](https://github.com/RicherMans/CED) audio tagging (AudioSet, 527 classes, 48 MB) over 5-second windows that overlap by half; only sounds that belong in a transcript are reported: music, singing, laughter, applause, cheering, crying, phone ringing, doorbell, dog, siren, alarm, traffic, rain… Keyboard clicks and breathing are not. ~7 s per 24 minutes. In SRT they are cues of their own (`[music]`), in JSON a list with times and scores.
- Both are computed in a second streamed pass over the file, so a 12-hour recording does not sit in memory. Without the models (offline) the transcript comes out as before, with a warning.
- With speakers or sounds on, the transcript is printed once the file is done (clustering needs all of it); `--no-speakers --no-events` brings back line-by-line output.

### Two tiers

- **Fast** (default): GigaAM v4 on CPU, ~60–70× realtime on an M1 Max (an hour in under a minute).
- **Precise** (`--precise`, or `model: gigaam-precise` in `brfly serve`): the same GigaAM transcript, then an LLM gets it in numbered batches of 40 sentences with your dictionary and returns the same lines corrected — names, product and tech terms in their usual spelling (`Claude`, `MCP` instead of `Клоде`, `НСП`), misheard words. Timing is untouched, so `--srt` stays valid; a line the LLM drops keeps the original. The pass runs inside brfly, not in LiteLLM (LiteLLM has no post-call hook for `/v1/audio/transcriptions`).

Why GigaAM + LLM and not whisper for the precise tier: see [docs/benchmarks.md](docs/benchmarks.md).

## Server, MCP, daemon

`brfly serve` keeps GigaAM (and any other model you list: Parakeet, whisper on Metal) loaded and answers the OpenAI audio API (for [LiteLLM](https://docs.litellm.ai), the `openai` SDK, curl) and MCP, from one process with one queue. `brfly mcp` is the same MCP over stdio, without a server. `brfly daemon` keeps the server running in the background on macOS. Full guide: [docs/server.md](docs/server.md).

```bash
brfly serve                                   # http://127.0.0.1:8765, no key: localhost only
brfly serve --host 0.0.0.0 --api-key s3cret   # reachable from the network, key required
brfly daemon                                  # the same under launchd: starts at login, restarts on a crash
brfly daemon status · brfly logs -f           # is it up · follow its log
```

```bash
curl http://127.0.0.1:8765/v1/audio/transcriptions \
  -H 'Authorization: Bearer s3cret' \
  -F file=@voice.ogg -F model=gigaam
# {"text":"Привет, Гриша. Как дела?"}
```

| Endpoint | |
|----------|---|
| `POST /v1/audio/transcriptions` | multipart `file` (anything ffmpeg reads) and `model` — any served name: `gigaam`, `gigaam-precise`, `parakeet`, `whisper`, … (`brfly serve --models parakeet,whisper`), `+speakers`/`+events` appended asks for speakers and sounds; an unknown name is a 404 `model_not_found`; `response_format`: `json` (default), `text`, `srt`, `vtt`, `verbose_json`; optional `speakers` (`auto`, a number, `off`) and `events` (`true`) — off unless asked (or `brfly serve --speakers auto --events`); errors in the OpenAI shape |
| `GET /v1/models` | the loaded model, plus `gigaam-precise` when an LLM is configured |
| `POST /mcp` | MCP over HTTP: `transcribe`, `list_models`, `status` (`/mcp/auth/<key>` for clients without headers) |
| `GET /health`, `/__up/*` | open, for monitors and k8s probes; never logged |
| `GET /metrics` | Prometheus: jobs, audio and processing seconds per model, queue, cancellations |

MCP clients:

```bash
claude mcp add --transport http brfly http://127.0.0.1:8765/mcp --header "Authorization: Bearer s3cret"
```

```json
{ "mcpServers": { "brfly": { "command": "npx", "args": ["-y", "brfly", "mcp"] } } }
```

Requests are recognized one at a time; a request whose client went away (e.g. LiteLLM timed out and used its fallback) is dropped from the queue or stopped. At a terminal `brfly serve` prints a banner with ready-made MCP and LiteLLM configs and a live box of the last requests; in a log file it writes one line per event and request, never the key.

| Option | Alias | Default | Description |
|--------|-------|---------|-------------|
| `--host` | | `127.0.0.1` (`BRFLY_HOST`) | Interface; `0.0.0.0` for every interface |
| `--port` | `-p` | `8765` (`BRFLY_PORT`) | Port |
| `--model` | `-m` | `gigaam` (`BRFLY_MODEL`) | GigaAM or Parakeet model, pulled on first use |
| `--api-key` | | `BRFLY_API_KEY` | Require `Authorization: Bearer <key>` |
| `--threads` | `-t` | min(8, CPUs) (`BRFLY_THREADS`) | CPU threads |
| `--max-mb` | | `25` (`BRFLY_MAX_MB`) | Largest upload; an hour of 128 kbit/s mp3 is ~57 MB, so raise it for long recordings |
| `--models-dir` | | `~/.local/share/brfly/models` | Model storage |
| `--llm-url`, `--llm-model`, `--llm-key`, `--dict` | | `BRFLY_LLM_*`, `BRFLY_DICTIONARY` | Enable `gigaam-precise`, as in `brfly t --precise` |
| `--speakers`, `--events` | | `off` (`BRFLY_SPEAKERS`), `false` (`BRFLY_EVENTS`) | Default for requests that do not send `speakers` / `events` |

Every option can also live in `~/.config/brfly/config.json` (flag > env > file), see [docs/server.md](docs/server.md#config-file).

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

Clients then call LiteLLM's `/v1/audio/transcriptions` with `model: gigaam` and their LiteLLM key. M1 first with a pod as fallback: [docs/benchmarks.md](docs/benchmarks.md#litellm-routing-m1-first-pod-as-fallback).

### From code

```ts
import { createGigaamRecognizer, createSpeechService, ensureGigaamModels, startTranscriptionServer } from 'brfly';

const recognizer = await createGigaamRecognizer(await ensureGigaamModels(modelsDir), 4);
for await (const phrase of recognizer.transcribe('voice.ogg')) console.log(phrase.text);

const service = createSpeechService({ model: 'gigaam:v4', transcribe: (file) => recognizer.transcribe(file) });
const server = await startTranscriptionServer({ host: '127.0.0.1', port: 8765, service });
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
| `whisper:large-v3-q5_0` | 1.1 GB | large-v3, 5-bit quantized |
| `whisper:large-v3-turbo` (`whisper:turbo`) | 1.6 GB | any language, fast |
| `parakeet:v3` (`parakeet`) | 488 MB | NVIDIA Parakeet TDT 0.6B v3, 25 European languages incl. Russian, punctuation, CPU |
| `silero-vad` | 644 KB | speech detection, pulled along with GigaAM / Parakeet |
| `silero-vad:ggml` | 885 KB | Silero VAD for `whisper-cli --vad` |
| `speaker:campplus` (`speaker`) | 28 MB | voice fingerprints: who speaks, `brfly voices` |
| `sound:ced-mini` (`sound`) | 48 MB | sound events: music, laughter, applause… |

Whisper models already installed elsewhere (Homebrew `whisper-cpp`, the [Handy](https://handy.computer) dictation app) are picked up and shown in `brfly list` with their location; `brfly rm` leaves them alone.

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
4. `~/Library/Application Support/com.pais.handy/models/` (Handy)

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
bun run bench        # WER on Golos + speed on a long file, see docs/benchmarks.md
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
  serve.ts        — `brfly serve`: OpenAI API + MCP + health/metrics in one process
  mcp.ts          — `brfly mcp`: MCP over stdio
  voices.ts       — `brfly voices`: the voice library
  analysisArgs.ts — --speakers / --events, shared by t and serve
  audioAnalysis.ts — second pass: voice fingerprints per sentence + sound tags per window
  speakers.ts     — clustering fingerprints into speakers, names from the library
  soundEvents.ts  — AudioSet tags → music / laughter / … events
  voices.ts (stt) — voices.json: add / average / remove
  daemon.ts       — `brfly daemon`, `brfly logs`: launchd agent (macOS)
  transcriptionServer.ts — HTTP routes + node:http server (streamed responses, client-abort)
  speechService.ts — one model, one queue, cancellation, counters
  mcpServer.ts    — MCP tools: transcribe, list_models, status
  mcpHttp.ts      — MCP over streamable HTTP, stateless
  metrics.ts      — Prometheus text for /metrics
  logger.ts, banner.ts — request box / event lines / startup banner (stderr)
  daemon/         — launchd plist, launchctl, install/up/status, log files
  settings/       — ~/.config/brfly/config.json → env
  format.ts       — transcript text / SRT / VTT formatting
  gigaam.ts       — GigaAM / Parakeet + Silero VAD via sherpa-onnx-node
  sentences.ts    — token timestamps → sentences; re-decoding phrases cut by the VAD
  sampleBuffer.ts — recent PCM kept for re-decoding
  llmCorrect.ts   — precise tier: LLM pass over the transcript (OpenAI-compatible API)
  whisperSegments.ts — whisper-cli (optionally with VAD) → timed segments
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

# brfly as a service: server, MCP, daemon, monitoring

brfly is four things in one npm package: a CLI (`brfly t`, batch mode), a JS/TS library
(`import … from 'brfly'`), a long-lived **server** and an **MCP server**. This page is about
the last two and everything that keeps them running: the daemon, logs, monitoring, config, and
how they plug into LiteLLM and MCP clients.

```
                       ┌──────────────── brfly serve (one process) ────────────────┐
LiteLLM, openai SDK ──►│ POST /v1/audio/transcriptions ─┐                          │
                       │ GET  /v1/models                │                          │
Claude Code, Cursor ──►│ POST /mcp, /mcp/auth/<key> ────┼─► SpeechService ─► GigaAM│
                       │                                │   one model, one queue,  │
uptime monitor ───────►│ GET  /health, /__up/*          │   counters               │
Prometheus ───────────►│ GET  /metrics ◄────────────────┘                          │
                       └───────────────────────────────────────────────────────────┘
Claude Desktop ──stdio──► brfly mcp (no server: loads the model on the first call)
```

## One core: SpeechService

`src/server/speechService.ts`. Every interface of a long-lived process calls `service.run()`:

- **each model loaded once**: the OpenAI endpoint and MCP never load a second copy; a model the
  request names (`parakeet`, `whisper`) loads on its first job and stays;
- **one queue** for all models: recognition is CPU/GPU-bound, so jobs run one at a time, in order. The LLM pass of
  `gigaam-precise` runs outside the queue: it needs network, not CPU;
- **cancellation**: a job whose caller went away (LiteLLM timed out and went to the fallback, an
  MCP client was closed) never starts if it was still queued, and stops at the next phrase if it
  was running. Without it the M1 would spend minutes on an hour of audio whose answer nobody reads;
- **counters**: jobs, failures and cancellations per model and per interface, seconds of audio and
  of processing — what `/health`, `/metrics` and the MCP `status` tool report.

## `brfly serve`

```bash
brfly serve                                   # http://127.0.0.1:8765, no key: localhost only
brfly serve --host 0.0.0.0 --api-key s3cret   # reachable from the network, key required
brfly serve --max-mb 200                      # hour-long recordings (~57 MB of 128 kbit/s mp3)
brfly serve --models parakeet,whisper:turbo   # more models, picked by the request's "model"
brfly serve --models parakeet --no-pull       # a pod without egress: installed models only
```

### Several models, one process

`--model` (`BRFLY_MODEL`, `model`) is the default, `--models` (`BRFLY_MODELS`, `models` in the
config file) adds more. The request's `model` field picks one; each loads on its first request
and then stays loaded, and all of them share one queue. The names a server lists — in
`/v1/models`, `/` and `/health` — are the short ones, the same on every machine, so LiteLLM can
send one name to the M1 and to its fallback:

| Name | Model | Runs on |
|---|---|---|
| `gigaam` | GigaAM v4, ru+en, punctuation | sherpa-onnx, CPU |
| `gigaam-precise` | GigaAM v4, then an LLM fixes names and terms | the same + an OpenAI-compatible LLM |
| `parakeet` (`parakeet-precise`) | Parakeet TDT 0.6B v3, 25 European languages | sherpa-onnx, CPU |
| `whisper` | whisper large-v3 | whisper-cli: Metal on Apple Silicon, CPU elsewhere |
| `whisper:turbo` | whisper large-v3-turbo | the same |

Any other catalog model works the same way (`gigaam:v3`, `whisper:small`). A request may also use
the full catalog name (`gigaam:v4`, `whisper:large-v3-turbo`), a LiteLLM provider prefix
(`openai/parakeet`) or `:latest`. `<name>-precise` exists for every GigaAM/Parakeet model when an
LLM is configured. Whisper takes the request's `language` (default: detect); GigaAM and Parakeet
detect on their own.

**A model the server does not serve is refused at once** — before the upload is saved, with no
fallback to the default model:

```json
HTTP 404
{"error":{"message":"The model \"whisper\" is not served here. Available: gigaam, gigaam-precise, parakeet (add +speakers or +events to any of them)",
          "type":"invalid_request_error","param":"model","code":"model_not_found"}}
```

LiteLLM treats that as a failed deployment and goes to its fallback. A request with no `model` at
all gets the default model (curl, quick tests).

Which models a server lists is decided at start:

- a whisper model needs `whisper-cli` on `PATH` (Homebrew `whisper-cpp`); without it the model is
  skipped with a `skipped whisper · no whisper-cli on PATH` log line;
- with `--no-pull` (`BRFLY_PULL=0`, `"pull": false`) a model that is not installed is skipped too —
  a pod without egress then lists exactly what its image holds. With pulling on (the default) a
  missing model is downloaded on its first request, which can take minutes for whisper: pull it
  beforehand (`brfly pull parakeet whisper:turbo`) on a machine LiteLLM routes to.

Whisper runs `whisper-cli` once per job (model load ~1 s on Metal) with the ggml Silero VAD
(`silero-vad:ggml`, pulled with the model; without it whisper still runs). A cancelled job kills
`whisper-cli`.

**GPU for GigaAM and Parakeet.** sherpa-onnx's macOS build does include onnxruntime's CoreML
provider, and it works, but on an M1 it is slower than the CPU for these int8 models: 25.6 s of
speech decodes in 0.38 s on 8 CPU threads and in 1.1–2.2 s with CoreML, and the model takes 4 s
instead of 0.8 s to load (CoreML compiles it on every start). So brfly keeps them on the CPU; the
GPU goes to whisper.

| Endpoint | Auth | |
|---|---|---|
| `POST /v1/audio/transcriptions` | key | OpenAI audio API: multipart `file`, `model`, `response_format` (`json`, `text`, `srt`, `vtt`, `verbose_json`) |
| `GET /v1/models` | key | every served model, the default first, plus `<name>-precise` when an LLM is configured |
| | | Speakers and sound events: the model name suffix `+speakers` / `+events` (`gigaam+speakers`, `gigaam-precise+speakers+events`), or the form fields `speakers` (`auto`, a number, `off`) and `events` (`true`/`false`). Then `json`/`verbose_json` add `speakers` and `events`, `text` gets `S1:` turns and `[music 0:00–0:07]` marks, `srt` gets `S1: ` cues, `vtt` uses `<v S1>`. Off unless asked, so plain OpenAI clients get the plain OpenAI answer; `brfly serve --speakers auto --events` (`"speakers": "auto", "events": true` in the config) changes the default |
| `POST /mcp` | key (Bearer) | MCP over streamable HTTP, stateless |
| `POST /mcp/auth/<key>` | key in the path | the same, for clients that cannot send headers (ChatGPT connectors) |
| `GET /health` (also `HEAD`) | open | `{"status":"ok","app":"brfly","version","model","models","busy","queued","uptime"}`; `model` is the default, `models` every served name; `pid` and `logs` only with the key |
| `GET /__up/<anything>` | open | uptime-monitor probe; the suffix is the monitor's own name |
| `GET /metrics` | open | Prometheus counters, see below |
| `GET /` | open | name, version, models, endpoint list |

`/health`, `/__up/*` and `/metrics` are answered and counted but **never logged**: monitors, the
k8s probes and `brfly daemon` poll them all day.

A second `brfly serve` on a port its twin already holds does not fail: it says which pid serves
the port and, at a terminal, follows that instance's log. It exits 0, so launchd does not treat
it as a crash.

Uploads go to a temp dir and are deleted after the request. The upload itself may take up to
15 minutes (`requestTimeout`); recognition has no time limit.

## MCP

Three tools, one implementation (`src/server/mcpServer.ts`) for both transports:

| Tool | |
|---|---|
| `transcribe` | `path` (a file on the machine brfly runs on) **or** `url` (http(s), up to `--max-mb`), `model` (any served name), `format` (`text`, `srt`, `vtt`, `json`), `speakers` (default `true`, or a number of people), `events` (default `true`) |
| `list_models` | the catalog: which models are served, which are installed, sizes |
| `status` | busy, queue, counters per model and interface, last error |

`transcribe` sends MCP **progress notifications** (seconds recognized of the total, with the
current phrase) when the client asks for progress, which keeps clients from timing out on an hour
of audio. `path` must be a regular file: a URL in `path` is refused, since ffmpeg would fetch it.

**stdio** — no server, the model loads on the first call (~1 s):

```json
{ "mcpServers": { "brfly": { "command": "npx", "args": ["-y", "brfly", "mcp"] } } }
```

**HTTP** — through a running `brfly serve` (or the daemon), sharing its model and queue:

```bash
claude mcp add --transport http brfly http://127.0.0.1:8765/mcp --header "Authorization: Bearer <key>"
```

```json
{ "mcpServers": { "brfly": { "type": "http", "url": "http://127.0.0.1:8765/mcp",
  "headers": { "Authorization": "Bearer <key>" } } } }
```

The header form keeps the key out of URLs, shell history and request logs; `/mcp/auth/<key>`
exists only for clients that cannot send headers. `brfly serve` prints all of these ready to
paste, with the real URL and key, when started at a terminal.

MCP over HTTP is stateless: a fresh MCP server per POST, torn down when its response stream ends.
`GET /mcp` answers 405 on purpose — a stateless server never pushes anything, so an SSE stream
opened by GET would hang until a proxy kills it.

## `brfly daemon` (macOS, launchd)

```bash
brfly daemon                 # install or start whatever is needed, then follow the log
brfly daemon status          # does launchd run it, does it answer /health
brfly daemon status --show-key
brfly logs -f                # = brfly daemon logs -f
brfly daemon restart         # pick up a new brfly version
brfly daemon install --host 0.0.0.0 --port 8765
brfly daemon uninstall [--purge]
```

- `~/Library/LaunchAgents/com.isuvorov.brfly.plist`, `chmod 600` — it holds the key. Starts at
  login, restarts after a crash (`KeepAlive.SuccessfulExit=false`), `ProcessType Interactive`.
- **The key is pinned.** A daemon has no terminal to print a generated key to, so `install` takes
  `--api-key`, `BRFLY_API_KEY`, the already-installed daemon's key, or generates one and shows it
  once. `--no-key` for localhost-only use.
- **launchd gives a job no environment**: the plist gets `PATH` (runtime dir first, Homebrew for
  `ffmpeg`), `HOME`, every `BRFLY_*` var, `XDG_*`. Keys that came from `config.json` are left out,
  so editing the file and `brfly daemon restart` is enough.
- `brfly daemon` with no action is `up`: not installed → install; the plist differs from what
  install would write now (new brfly, new flags) → reinstall; answers `/health` → nothing;
  loaded but silent → restart; unloaded → start.
- Logs: `~/.local/share/brfly/logs/server.log` and `server.error.log` (`BRFLY_LOG_DIR`),
  rotated at 10 MB on (re)install; `brfly logs -f` follows with `tail -F`.
- **brfly.app launcher**, as in awesome-things: the job runs
  `~/.local/share/brfly/brfly.app/Contents/MacOS/brfly <node> <cli.js> serve`, a tiny compiled
  binary that spawns node and forwards signals. System Settings → Login Items then shows
  **brfly** with the butterfly icon instead of a bare "node"/"exec", and macOS privacy prompts
  (the MCP `transcribe` tool reading `~/Downloads`) name brfly and cover only it. The bundle is
  built and signed on `install` (needs the Command Line Tools; `xcode-select --install`), with
  your Developer ID or Apple Development certificate when the keychain has one — an ad-hoc
  signature has no Team ID and Login Items would still say "exec". `BRFLY_SIGN_IDENTITY` picks a
  certificate (`-` = ad-hoc), `--no-launcher` skips the bundle. It is rebuilt only when its source,
  icon (`assets/AppIcon.icns`, `bun run build:icon` from `docs/logo.png`) or certificate changes:
  every rebuild is a new signature, and macOS asks for its grants again.
- `ProgramArguments` then has `<node or bun> <real path of cli.js> serve`; a Homebrew Cellar path is
  swapped for the stable `/opt/homebrew/bin/node`, which survives `brew upgrade`.

On Linux there is no daemon command: run `brfly serve` under systemd or in a container (below).

## Logs

Everything goes to **stderr** — under `brfly mcp` stdout is the protocol.

At a terminal, `brfly serve` prints a banner (URLs, the key, ready-made Claude Code / MCP /
LiteLLM configs), then redraws a box with the last requests:

```
  ┌── Requests ─────────────────────────────────────────────────────────────────────────┐
  │ 12:21:23 POST   transcribe gigaam:v4 meeting.mp3 54.2 MB    200   58.1s  3600.0s audio · ×62 │
  │ 12:22:40 POST   mcp transcribe {path:/Users/me/voice.ogg}    200  484ms  25.4s audio · ×53   │
  │ 12:23:02 POST   transcribe gigaam-precise call.m4a 3.1 MB    200   14.2s  610.0s audio · ×43 │
  └─────────────────────────────────────────────────────────────────────────────────────┘
```

Without a terminal (launchd, `kubectl logs`, a pipe) — one line per event, no banner (it would
carry the key), colours only with `FORCE_COLOR` (the daemon sets it; `NO_COLOR` always wins):

```
12:21:21 loading gigaam · 8 threads · pid 10836
12:21:22 started v0.2.0 · pid 10836 · http://127.0.0.1:8765 · gigaam:v4, gigaam-precise · 8 threads · max 200 MB · key on
12:21:23 POST   transcribe gigaam:v4 speech-ru.ogg 63 KB                 200  484ms  25.4s audio · ×53
12:30:00 stopped SIGTERM
```

A transcription line shows the answering model, the file and its size, the time, the audio length,
×realtime and the wait in the queue when it was over a second. MCP lines show the tool and its
arguments and are written when the response stream ends, so the time is the real one. Keys never
reach a log line (`/mcp/auth/…`).

## Monitoring

- **Liveness**: `GET /health` (or `HEAD`, or `/__up/<name>` to keep it out of the request log).
  It answers while a long file is being recognized.
- **Metrics**: `GET /metrics`, Prometheus text format:

| Metric | |
|---|---|
| `brfly_info{version,model}` | always 1 |
| `brfly_uptime_seconds` | |
| `brfly_busy`, `brfly_queue_length` | recognizing now / jobs waiting |
| `brfly_transcriptions_total{model}` | jobs by answering model (`gigaam:v4`, `gigaam-precise`) |
| `brfly_transcription_failures_total{model}` | |
| `brfly_transcriptions_cancelled_total` | callers that went away |
| `brfly_transcriptions_by_source_total{source}` | `openai` / `mcp` |
| `brfly_audio_seconds_total{model}`, `brfly_processing_seconds_total{model}` | ×realtime = their ratio |
| `brfly_http_requests_total{route,status}` | `route` is a fixed name, never a path |

## Config file

`~/.config/brfly/config.json` (`BRFLY_CONFIG`, `XDG_CONFIG_HOME`). Every key is an environment
variable; precedence is flag > env > file > default. Unknown keys are errors; `_x` and `//` keys
are comments.

```json
{
  "host": "0.0.0.0",
  "port": 8765,
  "apiKey": "…",
  "model": "gigaam",
  "models": ["parakeet", "whisper", "whisper:turbo"],
  "threads": 8,
  "maxMb": 200,
  "llm": { "url": "https://litellm.example.com/v1", "model": "claude-haiku-5-5", "apiKey": "sk-…" },
  "dictionary": "/Users/me/team-terms.txt"
}
```

That is the M1 behind LiteLLM: four recognizers plus `gigaam-precise` and `parakeet-precise`,
whose LLM pass goes back through LiteLLM with a key of its own (`claude-haiku-5-5` is fast and
cheap enough for line-by-line correction). Without `llm` the `-precise` names are not served.
`brfly daemon restart` after editing the file.

| Key | Env |
|---|---|
| `host`, `port`, `apiKey` | `BRFLY_HOST`, `BRFLY_PORT`, `BRFLY_API_KEY` |
| `model`, `threads`, `maxMb`, `modelsDir` | `BRFLY_MODEL`, `BRFLY_THREADS`, `BRFLY_MAX_MB`, `BRFLY_MODELS_DIR` |
| `models` (array), `pull` | `BRFLY_MODELS` (comma-separated), `BRFLY_PULL` (`0` = installed models only) |
| `speakers` (`"auto"`, N, `false`), `events` | `BRFLY_SPEAKERS`, `BRFLY_EVENTS`: the analysis default for every request |
| `llm.url`, `llm.model`, `llm.apiKey` | `BRFLY_LLM_BASE_URL`, `BRFLY_LLM_MODEL`, `BRFLY_LLM_API_KEY` |
| `dictionary` | `BRFLY_DICTIONARY` |

A file holding keys that other users can read gets a `chmod 600` warning.

## LiteLLM

brfly speaks the OpenAI audio API, so LiteLLM proxies it as an `openai/` model. With the M1 as the
fast deployment and the pod as the fallback, see the draft and the open questions in
[benchmarks.md → LiteLLM routing](benchmarks.md#litellm-routing-m1-first-pod-as-fallback). What
brfly does for that setup:

- the same model names on every brfly, and a 404 `model_not_found` for a name a machine does not
  serve, so LiteLLM goes to the fallback instead of getting another model's answer;
- a request LiteLLM gave up on is cancelled, so the M1 is free for the next one;
- `GET /health` answers while busy, and `busy`/`queued` say why a request is slow;
- `--max-mb` (or `maxMb`) on both brfly instances for hour-long uploads;
- one log line per request with the audio length and ×realtime on both sides.

**LiteLLM forwards only the OpenAI transcription fields** (`model`, `language`, `prompt`,
`response_format`, `temperature`, `timestamp_granularities`) to an `openai/` deployment: the
`speakers` and `events` form fields never reach brfly. Through LiteLLM, ask for them in the name —
a `model_name: gigaam+speakers` entry with `model: openai/gigaam+speakers` — or set the default
on the brfly side (`"speakers": "auto", "events": true`).

LiteLLM's MCP gateway can proxy brfly's MCP too (`mcp_servers:` with `url: http://<brfly>/mcp`
and the `Authorization` header), so agents reach `transcribe` with their LiteLLM key.

## Speakers and sounds

The same analysis as `brfly t` (README → "Who speaks, and what else is heard"), inside the queue
right after recognition. Its models (`speaker:campplus`, `sound:ced-mini`) are pulled the first
time a request asks; a pod without egress needs them baked into the image
(`brfly pull speaker sound`). If they cannot be loaded the request still gets its transcript and
the failure goes to the log and to `status`. The voice library (`voices.json`) is read on every
request, so `brfly voices add` takes effect without a restart.

## In a container / Kubernetes

`axxxdev-devops-brfly` runs `brfly serve` in a pod: models baked into the image, `NO_COLOR=1`, no
egress. Give it `BRFLY_MODELS` with what the image holds (`brfly pull gigaam parakeet` at build
time; whisper large is too heavy for a CPU pod) and `BRFLY_PULL=0`, so a model that is not there
answers 404 at once instead of trying to download. A new brfly version brings `/mcp`, `/metrics` and the quiet `/health` with a version bump
in its `package.json`. The pod's MCP `transcribe` tool works with `url` only if the pod may reach
that URL — the egress fence says no, so there it serves `status` and `list_models`.

## From code

```ts
import { createMcpServer, createSpeechService, startTranscriptionServer } from 'brfly';

const service = createSpeechService({ model: 'gigaam:v4', transcribe: (file) => recognizer.transcribe(file) });
const server = await startTranscriptionServer({ host: '127.0.0.1', port: 8765, service });
const mcp = createMcpServer({ service, modelsDir });   // connect to any MCP transport
```

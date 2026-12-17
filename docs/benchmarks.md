# Benchmarks

`bun run bench` measures every speech engine brfly has on the same inputs:

- **WER** on the first 300 utterances of the [Golos](https://github.com/salute-developers/golos) test sets (SberDevices, public, human references): `crowd` — read speech recorded on phones, `farfield` — smart-speaker microphones at a distance. Read from the Hugging Face parquet mirror (`bond005/sberdevices_golos_*`) and cached as WAV.
- **Speed** on a long real recording (`test-assets/2026-02-16 10-45-58.mp3`, 23:44 of Russian meeting speech; not in the repo): wall time end to end, ×realtime = audio length / time.

```bash
bun run bench                                  # all engines, 300 utterances per subset, the long file
bun run bench --engines gigaam,parakeet        # some engines
bun run bench --limit 100 --long=              # fewer utterances, no long file (note the "=": bun drops an empty arg)
bun run bench --cpu --label pod                # whisper on CPU only, results saved as bench/results/pod.json
BRFLY_LLM_BASE_URL=http://litellm:4000/v1 BRFLY_LLM_MODEL=<model> BRFLY_LLM_API_KEY=… \
  bun run bench --engines gigaam-llm --dict team.txt
```

| Engine id | What runs |
|-----------|-----------|
| `gigaam` | GigaAM v4 via sherpa-onnx, CPU — what `brfly t` does |
| `gigaam-llm` | the same + the LLM pass of `--precise` (needs `BRFLY_LLM_*`) |
| `whisper-turbo` | whisper-cli large-v3-turbo with `--vad` (ggml Silero), Metal unless `--cpu` |
| `parakeet` | NVIDIA Parakeet TDT 0.6B v3 int8 via sherpa-onnx, CPU |

Results go to `bench/results/<label>.json` (committed); dataset cache and the transcripts behind every number (`*.tsv` per utterance, `long.*.srt`) go to `$XDG_DATA_HOME/brfly/bench` (`BRFLY_BENCH_DIR`).

WER normalization (`bench/wer.ts`): lowercase, ё → е, punctuation dropped, hyphens split, numbers spelled out in Russian (`60 000` → `шестьдесят тысяч`). Corpus WER: all errors over all reference words. Known bias that hits every engine: Latin vs Cyrillic spelling of brands (`hd` vs `аш ди`, `comedy club` vs `камеди клаб`) and ordinals (`22-я`) count as errors. Golos is part of GigaAM's training domain (both are Sber's), so its Golos numbers are optimistic; the long-file check is the out-of-domain sanity check.

## Results — M1 Max, 8 threads, 2026-12-15

| Engine | WER crowd | WER farfield | Golos ×RT | Long file (23:44) | Long ×RT |
|--------|-----------|--------------|-----------|-------------------|----------|
| GigaAM v4 | **5.2%** | **4.6%** | 33× | 21.0 s, 2255 words, 210 sentences | **68×** |
| Parakeet TDT 0.6B v3 | 4.5% | 13.5% | 29× | 24.1 s, 2282 words | 59× |
| Whisper large-v3-turbo + VAD, CPU | 16.5%¹ | — | <1× ² | — | — |
| GigaAM v4 + LLM | not measured: no LLM reachable from the sandbox the numbers were taken in | | | | |

¹ First 51 crowd utterances only (GigaAM 3.5%, Parakeet 3.9% on the same 51). Typical failures: the VAD drops a whole short clip (empty output), and hallucinated credits («Редактор субтитров А.Семкин Корректор А.Егорова») for a one-word clip.
² On CPU every clip runs the encoder over a full 30 s window: 100 utterances did not finish in 10 minutes. Whisper GPU (Metal) numbers need a run outside the sandbox: `bun run bench --engines whisper-turbo`.

The earlier manual check on the same long file: whisper large-v3 (Metal) lost 11:00–23:42 entirely.

### What changed in GigaAM for these numbers

Before (v0.1.0) on the same inputs: Golos crowd 10.9%, farfield **33.9%**; long file 22.2 s, 2142 words, 160 VAD pieces cut mid-phrase.

- Silero VAD threshold 0.5 → 0.3, ±0.5/0.3 s padding around each piece: the VAD marks speech late and ends it early, so first and last words were lost (farfield 33.9% → 14% from the threshold alone).
- Files up to 20 s (voice messages, Golos) are decoded whole, without the VAD.
- Sentences from token timestamps; the unfinished last sentence of each piece is decoded again with the next one (+5% words on the long file at the same speed).

### Precise tier decision

`--precise` / `gigaam-precise` = **GigaAM + LLM pass** (b), not whisper (c): whisper turbo was 4–5× worse on WER here, on CPU it is far below realtime (the pod has no GPU), and it drops long stretches of a real recording. The LLM pass keeps GigaAM's timing and only fixes text, so it can only help on names and terms; its WER still has to be measured with a real LLM (see the command above).

### To do

- `gigaam-llm` with the LiteLLM model and a team dictionary; whisper-turbo on Metal.
- The same table on the pod's CPU: `bun run bench --cpu --label pod` inside the brfly image (the repo + `bun install`; models pulled into `BRFLY_MODELS_DIR`).

## LiteLLM routing: M1 first, pod as fallback

A draft to verify on the stand. Each public name has two deployments: brfly on the M1 (fast) and brfly in the pod (`ns apps`, CPU). LiteLLM tries the M1 first; when it is offline, a short timeout and a cooldown send the requests to the pod.

```yaml
model_list:
  - model_name: gigaam
    litellm_params:
      model: openai/gigaam
      api_base: https://<m1-https>/v1
      api_key: os.environ/BRFLY_M1_KEY
      timeout: 600          # an hour of audio takes ~1 min on the M1
    model_info: { mode: audio_transcription }
  - model_name: gigaam-pod
    litellm_params:
      model: openai/gigaam
      api_base: http://brfly.apps.svc.cluster.local:8765/v1
      api_key: os.environ/BRFLY_POD_KEY
      timeout: 1800
    model_info: { mode: audio_transcription }
  # gigaam-precise / gigaam-precise-pod: the same with model: openai/gigaam-precise
  # (brfly serve started with --llm-url/--llm-model, or BRFLY_LLM_* in the pod env)

router_settings:
  fallbacks: [{ gigaam: [gigaam-pod] }, { gigaam-precise: [gigaam-precise-pod] }]
  allowed_fails: 1
  cooldown_time: 120
  retry_policy: { TimeoutErrorRetries: 0 }
```

Still to check on the stand (not verifiable from here):

- whether LiteLLM applies `fallbacks` and cooldowns to `/v1/audio/transcriptions` (they are documented for chat; for audio, check the proxy logs on a stopped M1). If not, list both deployments under the same `model_name` with `order: 1` / `order: 2`, which uses the router's deployment selection instead of fallbacks;
- the upload size: an hour of 128 kbit/s mp3 is ~57 MB and 64 kbit/s mono Opus ~29 MB. brfly accepts 25 MB by default — start it with `--max-mb 200` on both sides — and LiteLLM and the ingress in front of the pod have their own body limits (e.g. nginx `client_max_body_size`);
- the connect timeout to the M1 when it is offline: an unreachable host fails fast only if nothing in between holds the TCP connection open.

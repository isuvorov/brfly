#!/usr/bin/env bash
# Builds the package into a Linux image and transcribes in it, the way a pod runs brfly:
# read-only root, HOME=/tmp, 3 GB of memory, installed models only. Any request that kills the
# process fails the run. Usage: scripts/docker-smoke.sh (needs docker and a built lib/).
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'docker rm -f brfly-smoke >/dev/null 2>&1 || true; rm -rf "$work"' EXIT

npm pack --pack-destination "$work" >/dev/null
mv "$work"/brfly-*.tgz "$work/brfly.tgz"
cp docker/smoke.Dockerfile "$work/Dockerfile"
docker build -q -t brfly-smoke "$work" >/dev/null

docker run -d --name brfly-smoke --read-only --tmpfs /tmp:rw,exec,size=512m \
  --memory 3g -p 18765:8765 brfly-smoke >/dev/null
url=http://127.0.0.1:18765
for _ in $(seq 60); do curl -fs "$url/health" >/dev/null && break; sleep 1; done
curl -fs "$url/health"; echo

ffmpeg -nostdin -loglevel error -f lavfi -i anullsrc=r=16000:cl=mono -t 0 "$work/empty.wav"
ffmpeg -nostdin -loglevel error -f lavfi -i "sine=f=440:d=0.1" -ar 16000 "$work/short.wav"

fail() { echo "FAIL: $*"; docker logs brfly-smoke; exit 1; }
post() { curl -s -o "$work/out" -w '%{http_code}' -m 120 "$url/v1/audio/transcriptions" "$@"; }

[ "$(post -F file=@tests/fixtures/speech-ru.ogg -F model=gigaam -F response_format=text)" = 200 ] || fail "gigaam: $(cat "$work/out")"
grep -q 'лукоморья' "$work/out" || fail "gigaam text: $(cat "$work/out")"
echo "gigaam: $(head -c 80 "$work/out")"
[ "$(post -F file=@tests/fixtures/speech-ru.ogg -F model=parakeet -F response_format=text)" = 200 ] || fail "parakeet: $(cat "$work/out")"
echo "parakeet: $(head -c 80 "$work/out")"
for file in empty.wav short.wav; do
  [ "$(post -F "file=@$work/$file" -F model=gigaam)" = 200 ] || fail "$file: $(cat "$work/out")"
  echo "$file: $(cat "$work/out")"
done
[ "$(post -F file=@tests/fixtures/speech-ru.ogg -F model=whisper)" = 404 ] || fail "whisper must be a 404: $(cat "$work/out")"
grep -q model_not_found "$work/out" || fail "404 body: $(cat "$work/out")"
echo "whisper: 404 model_not_found"

[ "$(docker inspect -f '{{.State.Running}} {{.RestartCount}}' brfly-smoke)" = "true 0" ] || fail "the server died"
curl -fs "$url/health" | grep -q '"models":\["gigaam","parakeet"\]' || fail "health: $(curl -s "$url/health")"
echo "OK: the container is still up, $(curl -s "$url/health")"

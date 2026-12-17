# What a Linux pod runs (axxxdev-devops-brfly on mercury): the npm package under node, CPU only,
# models baked in. CI builds it from `npm pack` and transcribes in it before a release goes out.
FROM node:24-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg curl ca-certificates bzip2 \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY brfly.tgz /tmp/brfly.tgz
RUN npm init -y >/dev/null && npm install --omit=dev /tmp/brfly.tgz && rm /tmp/brfly.tgz
ENV PATH=/app/node_modules/.bin:$PATH \
  LD_LIBRARY_PATH=/app/node_modules/sherpa-onnx-linux-x64 \
  BRFLY_MODELS_DIR=/models \
  NO_COLOR=1
RUN brfly pull gigaam parakeet
ENV HOME=/tmp BRFLY_MODELS=gigaam,parakeet BRFLY_PULL=0
EXPOSE 8765
CMD ["brfly", "serve", "--host", "0.0.0.0", "--threads", "3"]

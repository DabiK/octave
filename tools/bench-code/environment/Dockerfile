FROM node:24.12.0-bookworm-slim@sha256:6d8047885b91084ceff824c02950be237dafcbfd3d1b6e69d49c919868e806be AS node

FROM node AS gateway
COPY gateway.ts /gateway.ts
USER node
ENTRYPOINT ["node", "/gateway.ts"]

FROM ghcr.io/scaleapi/swe-bench_pro-v2@sha256:7cae127d37e28600d08026f70cbc2aef029ab2c9daf0bba67c912cec5fb4d0d0 AS agent
COPY --from=node /usr/local/ /usr/local/
RUN apt-get update && apt-get install -y --no-install-recommends ripgrep ca-certificates && rm -rf /var/lib/apt/lists/*
COPY cli-package.json cli-package-lock.json /opt/cli/
RUN cd /opt/cli && mv cli-package.json package.json && mv cli-package-lock.json package-lock.json && npm ci --omit=dev --ignore-scripts \
    && node node_modules/@opencode/cli/postinstall.mjs && node node_modules/@anthropic-ai/claude-code/install.cjs \
    && ln -s /opt/cli/node_modules/.bin/codex /usr/local/bin/codex \
    && ln -s /opt/cli/node_modules/.bin/claude /usr/local/bin/claude \
    && ln -s /opt/cli/node_modules/.bin/opencode /usr/local/bin/opencode
# Harness-only dependency: Python namespace copy for task.fork/checkpoint.
RUN /usr/local/bin/python3 -m pip install --no-cache-dir --disable-pip-version-check --index-url https://pypi.org/simple dill==0.4.1
COPY runtime/ /opt/harness/
RUN cd /opt/harness && npm ci --omit=dev --ignore-scripts \
    && mkdir -p .venv/bin && ln -s /usr/local/bin/python3 .venv/bin/python \
    && useradd --uid 1000 --create-home --shell /bin/bash agent \
    && rm -rf /root/.cache /root/.npm /root/.config /build.sh /preprocess.sh \
    && cd /app && rm -rf .git && git init -q && git add -f . \
    && git -c user.name=Codebench -c user.email=codebench@invalid commit -qm 'Frozen candidate base (upstream revision in external manifest)' \
    && git config core.hooksPath /dev/null && chown -R 1000:1000 /app /home/agent \
    && mkdir /state && chown 1000:1000 /state
USER 1000:1000
WORKDIR /app
ENTRYPOINT []

FROM agent AS navigation
USER root
RUN rm -rf /app && mkdir /app && chown 1000:1000 /app
USER 1000:1000

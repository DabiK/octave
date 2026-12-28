#!/bin/bash
# Prépare le banc court : tâches, images et volumes des trois outils. Relançable : ce qui existe déjà est gardé.
# Usage : tools/bench-rapide/prepare.sh DOSSIER
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; repo="$(cd "$here/../.." && pwd)"; out="$1"; mkdir -p "$out"; out="$(cd "$out" && pwd)"
DEEPSWE=0b9fabbb63b9104d678fe965e1632f2dd9eaa2ea
OCTAVE=1239d1e33885e21825e58bbe57e094c9c92fb0f3
TASKS=(opa-template-string-reconstruction fastapi-implicit-head-options go-critic-doc-link-checker arktype-json-schema-refs-dependencies
  kea-atomic-signal-selectors optique-conditional-option-dependencies etree-xml-diff-patch textual-kitty-key-phases)
HELPER=alpine:3.23.4@sha256:5b10f432ef3da1b8d4c7eb6c487f2f5a8f096bc91145e68878dd4a5019afde11

if [ ! -d "$out/sources" ]; then
  tmp="$out/deep-swe.tmp"; rm -rf "$tmp"
  git clone -q --filter=blob:none --no-checkout https://github.com/datacurve-ai/deep-swe "$tmp"
  git -C "$tmp" sparse-checkout set --no-cone "${TASKS[@]/#/tasks/}"
  git -C "$tmp" checkout -q "$DEEPSWE"
  mkdir "$out/sources.tmp"; for task in "${TASKS[@]}"; do cp -R "$tmp/tasks/$task" "$out/sources.tmp/"; done
  mv "$out/sources.tmp" "$out/sources"; rm -rf "$tmp"
fi
for task in "${TASKS[@]}"; do
  image="$(grep -h '^docker_image' "$out/sources/$task/task.toml" | cut -d'"' -f2)"
  docker image inspect "$image" >/dev/null 2>&1 || docker pull -q --platform linux/amd64 "$image"
done
docker image inspect alpine/socat:1.8.0.3 >/dev/null 2>&1 || docker pull -q alpine/socat:1.8.0.3

ready() { docker volume inspect "$1" >/dev/null 2>&1 && docker run --rm -v "$1:/v:ro" "$HELPER" test -f /v/READY; }
if ! ready octave-bench-1239d1e; then
  docker volume create octave-bench-1239d1e >/dev/null
  git -C "$repo" archive "$OCTAVE" bin src python scripts package.json package-lock.json |
    docker run --rm -i -v octave-bench-1239d1e:/o "$HELPER" sh -c 'rm -rf /o/* /o/.venv; tar -x -C /o'
  docker run --rm -i --platform linux/amd64 -v octave-bench-1239d1e:/opt/octave node:24-bookworm bash -s "$OCTAVE" <<'IN'
set -euo pipefail
cd /opt/octave; mkdir -p node/bin tools/bench-rapide; cp /usr/local/bin/node node/bin/node; touch tools/bench-rapide/octave-headless.ts; echo "$1" > COMMIT
npm ci --omit=dev --no-audit --no-fund --loglevel=error
curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/tmp/uv sh >/dev/null 2>&1
PATH=/tmp/uv:$PATH UV_PYTHON_INSTALL_DIR=/opt/octave/pythons node scripts/setup-python.ts
.venv/bin/python -c 'import sys,dill; print("python", sys.version.split()[0], "dill", dill.__version__)'
chmod -R a+rX .; touch READY
IN
fi
if ! ready codex-bench-0.180.0 || ! ready opencode-bench-2.6.7; then
  docker run --rm -i --platform linux/amd64 -v codex-bench-0.180.0:/opt/codex -v opencode-bench-2.6.7:/opt/opencode node:24-bookworm bash -s <<'IN'
set -euo pipefail
mkdir -p /opt/codex/node/bin; cp /usr/local/bin/node /opt/codex/node/bin/node
npm install --prefix /opt/codex --no-audit --no-fund --loglevel=error @openai/codex@0.180.0
npm install --prefix /opt/opencode --no-audit --no-fund --loglevel=error @opencode/cli@2.6.7
/opt/codex/node_modules/.bin/codex --version; /opt/opencode/node_modules/.bin/opencode2 --version
chmod -R a+rX /opt/codex /opt/opencode; touch /opt/codex/READY /opt/opencode/READY
IN
fi
echo "Ready: $out"

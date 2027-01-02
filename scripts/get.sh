#!/bin/sh
# Installe la dernière version publiée d'Octave sous macOS et Linux, sans Git, Node ni Python à préparer :
#   curl -fsSL https://github.com/DabiK/octave/releases/latest/download/install.sh | sh
#   curl -fsSL … | sh -s -- --skip-chromium
# Télécharge l'archive de cette machine, compare son empreinte à celle publiée, puis laisse la nouvelle version s'installer
# (bin/install-release.ts). Relancer ce script répare ou met à jour. Publié sous le nom install.sh avec chaque version.
# Tout est dans une fonction : un téléchargement coupé du script ne lance jamais la moitié d'une installation.
set -eu
unset CDPATH

fail() { printf 'octave: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Usage: install.sh [--skip-gondolin] [--skip-chromium] [--skip-desktop] [--force]
  --skip-gondolin  Skip the micro-VM for subagents.
  --skip-chromium  Skip the browser the agent uses to check web pages.
  --skip-desktop   Skip the app window. You keep the terminal.
  --force          Replace an octave command that launches another copy.
Environment: OCTAVE_INSTALL_DIR (default ~/.local/share/octave-app), OCTAVE_BIN_DIR (default ~/.local/bin).
EOF
}

download() { curl --proto '=https,file' --proto-redir '=https' -fL --retry 2 --connect-timeout 20 "$@"; }

main() {
  for arg in "$@"; do case $arg in
    -h|--help) usage; exit 0 ;;
    --skip-gondolin|--skip-chromium|--skip-desktop|--force) ;;
    *) printf 'octave: unknown option "%s".\n' "$arg" >&2; usage >&2; exit 2 ;;
  esac; done

  case $(uname -s) in Darwin) platform=darwin ;; Linux) platform=linux ;; *) fail "this installer is for macOS and Linux. On Windows, use install.ps1." ;; esac
  case $(uname -m) in arm64|aarch64) arch=arm64 ;; x86_64|amd64) arch=x64 ;; *) fail "no version is published for $(uname -m)." ;; esac
  # Un terminal sous Rosetta se dit Intel sur un Mac Apple Silicon.
  if [ "$platform" = darwin ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then arch=arm64; fi
  name=octave-$platform-$arch.tar.gz
  for tool in curl tar; do command -v "$tool" >/dev/null 2>&1 || fail "$tool not found. Install it, then try again."; done
  if command -v sha256sum >/dev/null 2>&1; then sum=sha256sum; elif command -v shasum >/dev/null 2>&1; then sum='shasum -a 256'; else fail "sha256sum not found. Install coreutils, then try again."; fi

  base=${OCTAVE_RELEASE_URL:-https://github.com/DabiK/octave/releases/latest/download}
  case $base in https://*|file://*) ;; *) fail "OCTAVE_RELEASE_URL must start with https:// or file://." ;; esac
  # Pas ~/.local/share/octave : GNU Octave y range ses propres données.
  root=${OCTAVE_INSTALL_DIR:-$HOME/.local/share/octave-app}
  case $root in /*) ;; *) root=$PWD/$root ;; esac
  [ ! -e "$root/app/.git" ] || fail "$root/app is a Git checkout of Octave. Set OCTAVE_INSTALL_DIR to another folder."

  mkdir -p "$root"
  root=$(cd "$root" && pwd -P)
  stage=$(mktemp -d "$root/.stage-XXXXXX")
  # Seul ce dossier, créé à l'instant par mktemp, est effacé à la sortie.
  trap 'rm -rf -- "${stage:?}"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  download -sS -o "$stage/SHA256SUMS" "$base/SHA256SUMS" || fail "could not reach the Octave releases. Check your connection and try again."
  expected=$(awk -v name="$name" '$2 == name || $2 == "*" name { print $1; exit }' "$stage/SHA256SUMS")
  [ -n "$expected" ] || fail "no version is published for $platform $arch."
  echo "Downloading Octave for $platform $arch..."
  download --progress-bar -o "$stage/$name" "$base/$name" || fail "the download stopped. Try again."
  [ "$($sum "$stage/$name" | awk '{ print $1 }')" = "$expected" ] || fail "the downloaded file does not match its published checksum. Nothing was installed. Try again."
  tar -xzf "$stage/$name" -C "$stage" || fail "could not unpack the download. Check the free space on this disk."

  # Le Node livré installe la suite, depuis le dossier temporaire ou depuis sa place s'il y est déjà.
  node=$stage/octave/runtime/bin/node
  [ -x "$node" ] && [ -f "$stage/octave/app/bin/install-release.ts" ] || fail "the downloaded version is incomplete."
  "$node" "$stage/octave/app/bin/install-release.ts" --root "$root" --stage "$stage/octave" "$@" </dev/null
}

main "$@"

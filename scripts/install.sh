#!/usr/bin/env bash
# Installe la commande `octave` : dépendances (npm ci), puis un petit script dans ${OCTAVE_BIN_DIR:-$HOME/.local/bin} qui fige
# le chemin de Node et celui de ce dépôt, puis bin/prepare.ts : moteur de VM, Python, page, fenêtre de bureau, Gondolin et
# Chromium, et le bilan.
# Relancer ce script est sans risque : il refait npm ci et la page, le reste seulement s'il manque, et ne remplace que la
# commande qu'il a lui-même écrite. Les options de saut sont retenues pour octave update et octave doctor.
# Dans un terminal, il propose la recherche locale Discover tant que personne n'a choisi, puis garde ce choix.
# Bash 3.2 (macOS) suffit.
set -euo pipefail
# Un CDPATH exporté ferait imprimer leur dossier aux cd des substitutions ci-dessous.
unset CDPATH

marker='octave-harness-command'

usage() {
  cat <<'EOF'
Usage: scripts/install.sh [--skip-gondolin] [--skip-chromium] [--skip-desktop] [--with-discovery] [--force] [--offline]
  --skip-gondolin  Skip the Gondolin VM for subagents (VM runtime, Linux guest Python and Alpine image).
  --skip-chromium  Skip Playwright Chromium (web checks and agent browser).
  --skip-desktop    Install terminal-only Octave without the Electron window.
                   These three choices persist for octave update and octave doctor. Rerun without them to reset.
  --with-discovery Enable Discover for new sessions without asking (off by default).
                   Requires local Ollama. Downloads a ~622 MB model if missing.
                   Octave ships a precomputed index and encodes queries locally. No API key required.
                   Without this flag, the installer asks in a terminal until you choose, then keeps your choice.
  --force          Replace an octave command pointing to another existing checkout.
  --offline        Write only the launcher. Do not download, prepare or change saved choices.
                   Also available as OCTAVE_INSTALL_OFFLINE=1. Run octave doctor to check for missing components.
Online installation checks readiness and reports any missing requirements.
Environment: OCTAVE_BIN_DIR (launcher directory, default ~/.local/bin), OCTAVE_NODE (Node executable, default from PATH).
EOF
}

fail() { printf 'install.sh: %s\n' "$*" >&2; exit 1; }

offline=${OCTAVE_INSTALL_OFFLINE:-}
[ "$offline" = 0 ] && offline=
force=
discovery=
# Mots fixes, passés tels quels à bin/prepare.ts : une chaîne plutôt qu'un tableau, vide sans erreur sous set -u en Bash 3.2.
skip=
for arg in "$@"; do
  case $arg in
    --offline) offline=1 ;;
    --force) force=1 ;;
    --with-discovery) discovery=1 ;;
    --skip-gondolin) skip="$skip --sans-gondolin" ;;
    --skip-chromium) skip="$skip --sans-chromium" ;;
    --skip-desktop) skip="$skip --sans-bureau" ;;
    --sans-gondolin|--sans-chromium|--sans-bureau) skip="$skip $arg" ;;
    -h|--help) usage; exit 0 ;;
    *) printf 'install.sh: unknown option "%s".\n' "$arg" >&2; usage >&2; exit 2 ;;
  esac
done
# Sans préparation, les options de saut ne seraient ni appliquées ni retenues : mieux vaut le dire que les ignorer.
if [ -n "$offline" ] && { [ -n "$skip" ] || [ -n "$discovery" ]; }; then
  printf 'install.sh: --offline (or OCTAVE_INSTALL_OFFLINE=1) only writes the launcher and cannot be combined with --skip-gondolin, --skip-chromium, --skip-desktop or --with-discovery. Remove the conflicting options.\n' >&2
  exit 2
fi

# Valeurs entre apostrophes pour sh : une apostrophe devient '\''. Boucle plutôt que ${//}, que Bash 3.2 traite mal ici.
quote() {
  local rest=$1 out=
  while :; do
    case $rest in
      *"'"*) out="$out${rest%%"'"*}'\\''"; rest=${rest#*"'"} ;;
      *) out="$out$rest"; break ;;
    esac
  done
  printf "'%s'" "$out"
}

# Chemin physique : Node résout les liens du point d'entrée, le lanceur compare ce chemin à argv.
repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
# Absolu avant tout cd, sans / final : le refus d'écraser et l'écriture visent le même fichier, et le contrôle du PATH compare juste.
bin_dir=${OCTAVE_BIN_DIR:-$HOME/.local/bin}
case $bin_dir in /*) ;; *) bin_dir=$PWD/$bin_dir ;; esac
while [ "${bin_dir%/}" != "$bin_dir" ] && [ "$bin_dir" != / ]; do bin_dir=${bin_dir%/}; done
target=$bin_dir/octave

command -v git >/dev/null 2>&1 || fail "git not found. Install Git (macOS: xcode-select --install), then try again."
node=${OCTAVE_NODE:-$(command -v node 2>/dev/null || true)}
[ -n "$node" ] || fail "Node.js not found. Install Node.js 24 or later (nodejs.org, nvm or Homebrew), then try again."
case $node in /*) ;; *) node="$(cd "$(dirname "$node")" && pwd -P)/$(basename "$node")" ;; esac
[ -x "$node" ] && [ ! -d "$node" ] || fail "Node.js not found. $node is not an executable."
major=$("$node" -p 'process.versions.node.split(".")[0]' 2>/dev/null || true)
case $major in ''|*[!0-9]*) fail "$node did not respond as Node.js. Install Node.js 24 or later, then try again." ;; esac
[ "$major" -ge 24 ] || fail "Node.js $("$node" --version 2>/dev/null) is too old. Octave requires version 24 or later."
# npm et ses scripts appellent « node » : celui qui est figé passe en tête du PATH, y compris sous nvm.
user_path=$PATH
PATH="$(dirname "$node"):$PATH"
export PATH
command -v npm >/dev/null 2>&1 || fail "npm not found next to $node or on PATH. Install npm and try again."
command -v uv >/dev/null 2>&1 || fail "uv not found. Install uv (https://docs.astral.sh/uv/) and try again."

# Jamais de remplacement d'un octave étranger (GNU Octave s'installe sous ce nom) : seul un fichier ordinaire marqué par ce script.
if [ -e "$target" ] || [ -L "$target" ]; then
  if [ -L "$target" ] || [ ! -f "$target" ] || ! grep -qF "$marker" "$target" 2>/dev/null; then
    fail "$target exists and was not written by this script (GNU Octave also uses this name). The installer will not replace it. Set OCTAVE_BIN_DIR to a different folder or remove the file yourself."
  fi
  # La commande d'une autre copie encore présente (un autre clone, un worktree) n'est remplacée que sur demande.
  previous=$(sed -n "s/^OCTAVE_HOME='\(.*\)'\$/\1/p" "$target" | sed "s/'\\\\''/'/g")
  # -ef : la même copie atteinte par un autre chemin (lien laissé après un déplacement) n'est pas une autre copie.
  if [ -n "$previous" ] && [ "$previous" != "$repo" ] && [ ! "$previous" -ef "$repo" ]; then
    if [ -f "$previous/bin/octave.ts" ] && [ -z "$force" ]; then
      fail "$target launches another copy of Octave ($previous). Rerun with --force to use this one ($repo) or choose another folder with OCTAVE_BIN_DIR."
    fi
    echo "The command used to launch $previous. It will now launch $repo."
  fi
fi

cd "$repo"
# true, false, ou rien si personne n'a encore choisi.
saved_discovery() {
  "$node" --input-type=module -e 'import { discoveryChoice } from "./src/discovery-config.ts"; process.stdout.write(String(discoveryChoice(process.cwd()) ?? ""))'
}
ci=${CI:-}
[ "$ci" != false ] || ci=
answer=
if [ -z "$offline" ]; then
  if [ -n "$discovery" ]; then
    echo "Discover requires local Ollama and will download a ~622 MB embedding model if missing."
    echo "Octave ships a precomputed index and encodes queries locally. No API key required."
  else
    case $(saved_discovery) in
      true) echo "Discover stays on. To turn it off, run npm run disable:discovery in $repo." ;;
      false) echo "Discover stays off. Use --with-discovery to enable it." ;;
      *)
        if [ -t 0 ] && [ -t 1 ] && [ -z "$ci" ]; then
          echo "Discover lets agents find Python operations by describing what they need."
          echo "It requires local Ollama, downloads a ~622 MB model if missing and encodes queries locally. No API key required."
          printf 'Enable Discover? [y/N] '
          # Saisie fermée (Ctrl+D) : pas de réponse, la question reviendra.
          if read -r answer; then
            case $answer in
              [yY]|[yY][eE][sS]) answer=yes ;;
              *)
                # Écrit tout de suite, au format de tools/discovery/setup.py : Python n'est pas encore prêt, et la suite peut échouer.
                answer=
                # Un choix fait ailleurs pendant que la question attendait est gardé.
                if [ -z "$(saved_discovery)" ]; then
                  mkdir -p .harness-state/discovery
                  printf '{"version":1,"enabled":false}\n' >.harness-state/discovery/enabled.json
                fi ;;
            esac
          else
            answer=
            echo
          fi
        else
          echo "Discover is off. Use --with-discovery to enable it."
          echo "The option requires local Ollama and downloads a ~622 MB model if missing."
        fi ;;
    esac
  fi
  echo "Installing dependencies (npm ci)…"
  # --include=optional : un omit=optional d'un npmrc sauterait le moteur de VM de Gondolin.
  npm ci --no-audit --no-fund --include=optional
  if [ -n "$discovery" ]; then
    # Publish the launcher only once both the runtime and its optional index are ready.
    # shellcheck disable=SC2086
    "$node" bin/prepare.ts --retenir $skip
    npm run setup:discovery
  fi
fi

mkdir -p "$bin_dir"
tmp=$(mktemp "$bin_dir/.octave.XXXXXX")
trap 'rm -f "$tmp"' EXIT
cat >"$tmp" <<EOF
#!/bin/sh
# $marker: generated by Octave scripts/install.sh. Regenerate with the installer instead of editing this file.
OCTAVE_HOME=$(quote "$repo")
OCTAVE_NODE=$(quote "$node")
export OCTAVE_HOME OCTAVE_NODE
if [ ! -x "\$OCTAVE_NODE" ]; then
  echo "octave: Node.js not found (\$OCTAVE_NODE). Rerun \$OCTAVE_HOME/scripts/install.sh." >&2
  exit 1
fi
if [ ! -f "\$OCTAVE_HOME/bin/octave.ts" ]; then
  echo "octave: Octave not found in \$OCTAVE_HOME. Rerun scripts/install.sh from the repository." >&2
  exit 1
fi
exec "\$OCTAVE_NODE" "\$OCTAVE_HOME/bin/octave.ts" "\$@"
EOF
chmod 755 "$tmp"
mv -f "$tmp" "$target"
trap - EXIT
echo "Launcher installed at $target (Node: $node, Octave: $repo)"
echo "Try octave --help"

case ":$user_path:" in
  *":$bin_dir:"* | *":$bin_dir/:"*)
    found=$(PATH=$user_path; command -v octave 2>/dev/null || true)
    if [ -n "$found" ] && [ ! "$found" -ef "$target" ]; then
      echo "Warning: another octave command comes first on PATH: $found. Move $bin_dir earlier in PATH or run $target." >&2
    fi
    ;;
  *)
    echo "Warning: $bin_dir is not on PATH. Add this line to ~/.zshrc (or ~/.bashrc) and open a new terminal:" >&2
    echo "  export PATH=$(quote "$bin_dir"):\"\$PATH\"" >&2
    ;;
esac

if [ -n "$offline" ]; then
  echo "Offline: skipped npm ci, VM runtime, Python, web interface, Gondolin, Chromium and desktop window. Run octave doctor to check for missing components."
  exit 0
fi
[ -z "$discovery" ] || exit 0
status=0
# shellcheck disable=SC2086
"$node" bin/prepare.ts --retenir $skip || status=$?
if [ -n "$answer" ]; then
  # Une option acceptée en passant ne fait pas échouer l'installation : Octave marche sans elle.
  npm run setup:discovery || echo "Discover was not enabled (see the error above). Octave works without it. To try again, run npm run setup:discovery in $repo."
fi
exit "$status"

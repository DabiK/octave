#!/usr/bin/env bash
# Installe la commande `octave` : dépendances (npm ci), puis un petit script dans ${OCTAVE_BIN_DIR:-$HOME/.local/bin} qui fige
# le chemin de Node et celui de ce dépôt, puis bin/prepare.ts : moteur de VM, Python, page, fenêtre de bureau, Gondolin et
# Chromium, et le bilan.
# Relancer ce script est sans risque : il refait npm ci et la page, le reste seulement s'il manque, et ne remplace que la
# commande qu'il a lui-même écrite. Les options de saut sont retenues pour octave update et octave doctor.
# Bash 3.2 (macOS) suffit.
set -euo pipefail
# Un CDPATH exporté ferait imprimer leur dossier aux cd des substitutions ci-dessous.
unset CDPATH

marker='octave-harness-command'

usage() {
  cat <<'EOF'
Usage : scripts/install.sh [--sans-gondolin] [--sans-chromium] [--sans-bureau] [--force] [--offline]
  --sans-gondolin  Ne pas préparer la micro-VM Gondolin des sous-agents (moteur de VM, Python Linux invité, image Alpine).
  --sans-chromium  Ne pas installer le Chromium de Playwright (vérifications web, navigateur des agents).
  --sans-bureau    Ne pas installer la fenêtre de bureau (Electron, app Octave) : octave --gui ouvre alors le navigateur.
                   Ces trois options sont retenues pour octave update et octave doctor ; relancez sans elles pour les retirer.
  --force          Remplacer une commande octave qui lance une autre copie d'Octave encore présente.
  --offline        N'écrire que la commande, sans rien télécharger ni préparer ni changer les choix retenus
                   (aussi : OCTAVE_INSTALL_OFFLINE=1).
                   octave doctor dira ensuite ce qui manque.
Sans --offline, l'installation finit par un bilan et échoue si un élément manque.
Variables : OCTAVE_BIN_DIR (dossier de la commande, défaut ~/.local/bin), OCTAVE_NODE (Node à figer, défaut celui du PATH).
EOF
}

fail() { printf 'install.sh : %s\n' "$*" >&2; exit 1; }

offline=${OCTAVE_INSTALL_OFFLINE:-}
[ "$offline" = 0 ] && offline=
force=
# Mots fixes, passés tels quels à bin/prepare.ts : une chaîne plutôt qu'un tableau, vide sans erreur sous set -u en Bash 3.2.
skip=
for arg in "$@"; do
  case $arg in
    --offline) offline=1 ;;
    --force) force=1 ;;
    --sans-gondolin|--sans-chromium|--sans-bureau) skip="$skip $arg" ;;
    -h|--help) usage; exit 0 ;;
    *) printf 'install.sh : option inconnue « %s ».\n' "$arg" >&2; usage >&2; exit 2 ;;
  esac
done
# Sans préparation, les options de saut ne seraient ni appliquées ni retenues : mieux vaut le dire que les ignorer.
if [ -n "$offline" ] && [ -n "$skip" ]; then
  printf 'install.sh : --offline (ou OCTAVE_INSTALL_OFFLINE=1) n'"'"'écrit que la commande ; --sans-gondolin, --sans-chromium et --sans-bureau n'"'"'y ont aucun effet, pas même sur les choix retenus. Relancez sans.\n' >&2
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

command -v git >/dev/null 2>&1 || fail "git introuvable. Installez Git (macOS : xcode-select --install), puis relancez."
node=${OCTAVE_NODE:-$(command -v node 2>/dev/null || true)}
[ -n "$node" ] || fail "Node.js introuvable. Installez Node.js 24 ou plus récent (nodejs.org, nvm ou Homebrew), puis relancez."
case $node in /*) ;; *) node="$(cd "$(dirname "$node")" && pwd -P)/$(basename "$node")" ;; esac
[ -x "$node" ] && [ ! -d "$node" ] || fail "Node.js introuvable : $node n'est pas un exécutable."
major=$("$node" -p 'process.versions.node.split(".")[0]' 2>/dev/null || true)
case $major in ''|*[!0-9]*) fail "$node ne répond pas comme Node.js. Installez Node.js 24 ou plus récent, puis relancez." ;; esac
[ "$major" -ge 24 ] || fail "Node.js $("$node" --version 2>/dev/null) est trop ancien : Octave demande la version 24 ou plus récente."
# npm et ses scripts appellent « node » : celui qui est figé passe en tête du PATH, y compris sous nvm.
user_path=$PATH
PATH="$(dirname "$node"):$PATH"
export PATH
command -v npm >/dev/null 2>&1 || fail "npm introuvable à côté de $node ni dans le PATH. Installez npm, puis relancez."
command -v uv >/dev/null 2>&1 || fail "uv introuvable. Installez-le (https://docs.astral.sh/uv/), puis relancez."

# Jamais de remplacement d'un octave étranger (GNU Octave s'installe sous ce nom) : seul un fichier ordinaire marqué par ce script.
if [ -e "$target" ] || [ -L "$target" ]; then
  if [ -L "$target" ] || [ ! -f "$target" ] || ! grep -qF "$marker" "$target" 2>/dev/null; then
    fail "$target existe et n'a pas été écrit par ce script (GNU Octave porte aussi ce nom) : il n'est pas remplacé. Choisissez un autre dossier avec OCTAVE_BIN_DIR=…, ou retirez ce fichier vous-même."
  fi
  # La commande d'une autre copie encore présente (un autre clone, un worktree) n'est remplacée que sur demande.
  previous=$(sed -n "s/^OCTAVE_HOME='\(.*\)'\$/\1/p" "$target" | sed "s/'\\\\''/'/g")
  # -ef : la même copie atteinte par un autre chemin (lien laissé après un déplacement) n'est pas une autre copie.
  if [ -n "$previous" ] && [ "$previous" != "$repo" ] && [ ! "$previous" -ef "$repo" ]; then
    if [ -f "$previous/bin/octave.ts" ] && [ -z "$force" ]; then
      fail "$target lance une autre copie d'Octave ($previous). Relancez avec --force pour la faire pointer vers celle-ci ($repo), ou choisissez un autre dossier avec OCTAVE_BIN_DIR=…."
    fi
    echo "La commande lançait $previous ; elle lancera $repo."
  fi
fi

cd "$repo"
if [ -z "$offline" ]; then
  echo "Dépendances (npm ci)…"
  # --include=optional : un omit=optional d'un npmrc sauterait le moteur de VM de Gondolin.
  npm ci --no-audit --no-fund --include=optional
fi

mkdir -p "$bin_dir"
tmp=$(mktemp "$bin_dir/.octave.XXXXXX")
trap 'rm -f "$tmp"' EXIT
cat >"$tmp" <<EOF
#!/bin/sh
# $marker : écrit par scripts/install.sh d'Octave. Relancez ce script pour le refaire ; ne le modifiez pas.
OCTAVE_HOME=$(quote "$repo")
OCTAVE_NODE=$(quote "$node")
export OCTAVE_HOME OCTAVE_NODE
if [ ! -x "\$OCTAVE_NODE" ]; then
  echo "octave : Node.js introuvable (\$OCTAVE_NODE). Relancez \$OCTAVE_HOME/scripts/install.sh." >&2
  exit 1
fi
if [ ! -f "\$OCTAVE_HOME/bin/octave.ts" ]; then
  echo "octave : Octave introuvable dans \$OCTAVE_HOME. Relancez scripts/install.sh depuis le dépôt." >&2
  exit 1
fi
exec "\$OCTAVE_NODE" "\$OCTAVE_HOME/bin/octave.ts" "\$@"
EOF
chmod 755 "$tmp"
mv -f "$tmp" "$target"
trap - EXIT
echo "Commande écrite : $target (Node : $node ; Octave : $repo)"
echo "Essayez : octave --help"

case ":$user_path:" in
  *":$bin_dir:"* | *":$bin_dir/:"*)
    found=$(PATH=$user_path; command -v octave 2>/dev/null || true)
    if [ -n "$found" ] && [ ! "$found" -ef "$target" ]; then
      echo "Attention : une autre commande octave passe avant dans le PATH : $found. Placez $bin_dir plus tôt dans le PATH, ou appelez $target." >&2
    fi
    ;;
  *)
    echo "Attention : $bin_dir n'est pas dans le PATH. Ajoutez cette ligne à ~/.zshrc (ou ~/.bashrc), puis ouvrez un nouveau terminal :" >&2
    echo "  export PATH=$(quote "$bin_dir"):\"\$PATH\"" >&2
    ;;
esac

if [ -n "$offline" ]; then
  echo "Sans réseau : npm ci, moteur de VM, Python, page, Gondolin, Chromium et fenêtre de bureau sautés. octave doctor dira ce qui manque."
  exit 0
fi
# En dernier, pour que le bilan clôture la sortie ; son code de sortie est celui de l'installation.
# shellcheck disable=SC2086 # $skip : mots fixes séparés par des espaces.
exec "$node" bin/prepare.ts --retenir $skip

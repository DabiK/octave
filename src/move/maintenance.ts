// Surveillance et opérations à distance. N’envoyer par SSH que des commandes fixes et ne jamais en renvoyer le texte libre.
import type { Maintenance, ServerHealth } from "../../gui/server-contract.ts";

/** bin/service.ts liste les dossiers des sessions ; service.log peut contenir une erreur quelconque. Filtrer sur place. */
export const monitorProbe = `
health() { printf 'octave-health:%s=%s\\n' "$1" "$2"; }
health cpus "$(getconf _NPROCESSORS_ONLN)"
[ ! -r /proc/loadavg ] || health load "$(cut -d' ' -f1 /proc/loadavg)"
[ ! -r /proc/meminfo ] || health availableMiB "$(awk '/^MemAvailable:/ {print int($2/1024)}' /proc/meminfo)"
health freeMiB "$(df -Pk "$HOME" | awk 'END {if ($4 ~ /^[0-9]+$/) print int($4/1024)}')"
health kernels "$(ps -ww -U "$(id -u)" -o args= | awk '/\\/python -P -s -m rlm[.]repl$/ {n++} END {if (NR) print n+0}')"
if printf '%s' "\${usage-$(octave --help 2>/dev/null)}" | grep -q 'octave service'; then
  octave service 2>/dev/null | awk '
    function emit(k,v) {print "octave-health:" k "=" v}
    /^Octave runs in the background / {emit("service","running")}
    /^Octave is stopping / {emit("service","stopping")}
    /^Octave is not running in the background/ {emit("service","stopped")}
    /^  Version / {if ($2=="current" || $2=="previous.") emit("version",$2=="current" ? "current" : "previous"); else if ($2=="another") emit("version","other")}
    /^  Sessions / {emit("total",int($2)); emit("running",int($3))}
    /^    / && (length($1)==8 && $1 ~ /^[0-9a-f]+$/ || $1=="starting") && $2 ~ /^(idle|running|closing)$/ && ++n<=32 {emit("session",$1 " " $2)}
    /^Start at boot: on, / {print "octave-check:refresh-boot=yes"}
    /^The service running now was started another way/ {print "octave-check:detached=yes"}'
fi
journal="\${HARNESS_AUTH_DIR:-$HOME/.harness}/service/service.log"
if [ -f "$journal" ] && [ ! -L "$journal" ]; then
  tail -c 32768 "$journal" | awk '
    function event(label) {print "octave-health:event=" $1 " " label}
    length($1)!=24 || $1 !~ /^[0-9T:Z.-]+$/ {next}
    $2=="started" || $2=="stopped" || $2=="stopping" {event($2)}
    $2=="failed:" {event("service failed")}
    $2=="engine" && $4 ~ /^(started|stopped)$/ {event($0 ~ / code=[1-9][0-9]*$/ ? "engine failed" : "engine " $4)}
    $2=="session" && $4=="reopening" {event("reopening session")}
    $2=="session" && $4=="not" && $5=="reopened:" {event("session not reopened")}
    / open sessions not recorded: / {event("sessions not recorded")}
    / bots unavailable$/ {event("bots unavailable")}' | tail -n 20
fi
`;

export function monitoring(text: string): ServerHealth {
  const result: ServerHealth = { service: "unknown", sessions: [], events: [] };
  for (const line of text.split("\n")) {
    const [, key, value] = /^octave-health:(\w+)=(.{1,70})$/.exec(line) ?? [];
    if (!value) continue;
    switch (key) {
      case "service": if (value === "running" || value === "stopped" || value === "stopping") result.service = value; break;
      case "version": if (value === "current" || value === "previous" || value === "other") result.version = value; break;
      case "cpus": case "load": case "availableMiB": case "freeMiB": case "kernels": case "total": case "running":
        if (/^\d{1,13}(?:\.\d{1,4})?$/.test(value)) result[key] = Number(value);
        break;
      case "session": {
        const [id, state] = value.split(" ");
        if (id && /^(?:[a-f0-9]{8}|starting)$/.test(id) && (state === "running" || state === "idle" || state === "closing") && result.sessions.length < 32) result.sessions.push({ id, state });
        break;
      }
      case "event":
        if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z (started|stopped|stopping|service failed|engine (started|stopped|failed)|reopening session|session not reopened|sessions not recorded|bots unavailable)$/.test(value)) result.events.push(value);
    }
  }
  result.events = result.events.slice(-20);
  return result;
}

// Dans un dossier propre à Octave. Le lanceur installé par install.sh retient le chemin absolu de Node.
export const toolPath = `PATH="$HOME/.local/share/octave-tools/node/bin:$PATH:$HOME/.local/bin:/usr/local/bin"; export PATH`;
export const repository = "https://github.com/DabiK/octave.git";

const tools = `
base="$HOME/.local/share/octave-tools"
bin="$HOME/.local/bin"
mkdir -p "$bin" "$base"
work=$(mktemp -d "$base/setup.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
cd "$work"
if ! command -v git >/dev/null; then
  # Paquet signé par la distribution ; ne pas utiliser apt install, ni prendre les droits de l'administrateur.
  apt-get download git && dpkg-deb -x ./git_*.deb unpacked || fail git
  [ ! -e "$base/git" ] && mv unpacked "$base/git" || fail git
  cat > git <<'EOF'
#!/bin/sh
prefix="$HOME/.local/share/octave-tools/git/usr"
export GIT_EXEC_PATH="$prefix/lib/git-core" GIT_TEMPLATE_DIR="$prefix/share/git-core/templates"
exec "$prefix/bin/git" "$@"
EOF
  chmod 700 git && ln git "$bin/git" && git --version || fail git
fi
download() { curl --proto '=https' --proto-redir '=https' -fsSL --connect-timeout 20 --max-time 300 -o "$2" "$1" || fail network; }
if ! node -e 'process.exit(+process.versions.node.split(".")[0] >= 24 ? 0 : 1)' || ! command -v npm >/dev/null; then
  case $(uname -m) in x86_64) arch=x64;; aarch64|arm64) arch=arm64;; *) fail platform;; esac
  url=https://nodejs.org/dist/latest-v24.x
  download "$url/SHASUMS256.txt" sums
  archive=$(awk -v suffix="-linux-$arch.tar.xz" 'index($2,suffix) && $2 ~ /^node-v24[.][0-9]+[.][0-9]+-linux-(x64|arm64)[.]tar[.]xz$/ {print $2; exit}' sums)
  [ -n "$archive" ] || fail node
  download "$url/$archive" "$archive"
  awk -v archive="$archive" '$2==archive' sums | sha256sum -c - || fail node
  mkdir node && tar -xJf "$archive" --strip-components=1 -C node && [ ! -e "$base/node" ] && mv node "$base/node" || fail node
  hash -r
  node --version && npm --version || fail node
fi
if ! command -v uv >/dev/null; then
  download https://astral.sh/uv/install.sh ./installer
  UV_UNMANAGED_INSTALL="$work/uv-bin" sh ./installer && ln "$work/uv-bin/uv" "$bin/uv" && uv --version || fail uv
fi`;

const install = `
repo="$HOME/octave"
if [ ! -e "$repo" ] && [ ! -L "$repo" ]; then
  git clone ${repository} "$repo" || fail clone
  touch "$repo/.git/octave-setup"
else
  [ ! -L "$repo" ] && [ -f "$repo/.git/octave-setup" ] && [ "$(git -C "$repo" remote get-url origin)" = '${repository}' ] && git -C "$repo" diff --quiet HEAD || fail exists
fi
OCTAVE_BIN_DIR="$HOME/.local/bin" OCTAVE_NODE="$(command -v node)" "$repo/scripts/install.sh" --skip-desktop --skip-chromium --skip-gondolin || fail install
rm -f "$repo/.git/octave-setup"`;

// Une ancienne version peut envoyer des arguments inconnus au modèle. Ne lui passer que les sous-commandes annoncées.
const service = "octave --help | grep -q 'octave service' || fail service";
const idle = `${service}
status=$(octave service) || fail service
printf '%s\\n' "$status" | grep -qE '^  Sessions  [0-9]+$|^Octave is not running in the background' || fail busy
printf '%s\\n' "$status" | grep -qE '^Octave is stopping |^  Version +another copy' && fail service`;
const commands: Record<Maintenance, string> = {
  tools, install,
  enableBoot: `${service}\nif [ ! -e "/var/lib/systemd/linger/$(id -un)" ]; then loginctl --no-ask-password enable-linger || fail linger; fi
  octave service enable || fail boot`,
  disableBoot: `${service}\noctave service disable || fail boot`,
  update: `${idle}\noctave --help | grep -q 'octave update' && octave update || fail update`,
  restart: `${idle}\noctave service restart || fail restart`,
};

export function maintenanceScript(operation: Maintenance): string {
  if (typeof operation !== "string" || !Object.hasOwn(commands, operation)) throw new Error("Unknown setup step.");
  return `${toolPath}
(
  set -eu
  umask 077
  export GIT_TERMINAL_PROMPT=0
  fail() { echo "octave-setup:$1" >&3; exit 1; }
  [ "$(id -u)" -gt 0 ] || fail root
  [ "$(uname -s)" = Linux ] || fail platform
  if command -v flock >/dev/null; then exec 9<"$HOME"; flock -n 9 || fail lock; fi
  ${commands[operation]}
  echo octave-setup:done >&3
) 3>&1 >/dev/null 2>&1
exit 0`;
}

const failures: Record<string, string> = {
  root: "Use a non-root SSH account.", platform: "Use a Linux account on x86-64 or arm64.", lock: "Another setup is in progress. Check again later.",
  git: "Could not install Git from the system package index. Ask an administrator to install Git and its dependencies.",
  network: "Download failed. Check HTTPS access, curl, certificates and disk space.",
  node: "Could not verify or install Node.js. Check tar, xz, sha256sum and ~/.local/share/octave-tools/node.",
  uv: "Could not install uv from Astral. Check HTTPS access and ~/.local/bin/uv.",
  exists: "~/octave already exists and was not changed. Use a separate account or move the directory yourself.",
  clone: "Could not clone Octave from GitHub. Check Git, HTTPS access and ~/octave.",
  install: "Installation did not finish. Check available space, Git, npm and uv access, then check again before retrying.",
  service: "Cannot verify this copy of the service. Check its status before trying again.",
  linger: "Ask an administrator to run loginctl enable-linger for this account, then check again.",
  busy: "Wait for running turns to finish, then check again.", boot: "Could not change startup. Check systemd and loginctl permissions.",
  update: "Update did not finish. Check that main is clean, tracks its upstream and can reach Git and npm. Check again before restarting.",
  restart: "Could not restart safely. Check for running turns and service errors.",
};

export function maintenanceResult(text: string): void {
  const code = text.trimEnd().split("\n").at(-1)?.match(/^octave-setup:([a-z]+)$/)?.[1];
  if (code === "done") return;
  throw new Error(code && Object.hasOwn(failures, code) ? failures[code] : "The operation may have been interrupted. Check the server before trying again.");
}

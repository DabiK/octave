#!/bin/sh
# Unattended overnight campaign for the fork prototype on the portfolio's real cases.
# Builds images and offline gates, then runs one trial at a time (free, fork, spawn) until a deadline,
# waiting while the Mac is short of memory and stopping a trial if memory runs out.
# Usage, from the repository root: sh tools/fork-check/night.sh ROOT PROOFS "YYYY-MM-DD HH:MM"
set -u
root="$1"; proofs="$2"; deadline=$(date -j -f "%Y-%m-%d %H:%M" "$3" +%s)
registry=tools/bench-code/cases/portfolio-2026-12-08/registry.json
mkdir -p "$root"
log() { echo "$(date '+%H:%M:%S') $*" | tee -a "$root/night.log"; }
free_pct() { memory_pressure 2>/dev/null | awk -F': ' '/free percentage/ { gsub("%", "", $2); print $2 }'; }
wait_ram() {
  while [ "$(free_pct)" -lt 25 ]; do
    [ "$(date +%s)" -ge "$deadline" ] && return 1
    log "mémoire libre $(free_pct)% < 25% : attente"; sleep 60
  done
}

if [ ! -f "$root/template/environment.json" ]; then
  log "construction de l'image de base"
  node tools/bench-code/cli.ts prepare --output "$root/template" > "$root/template.log" 2>&1 || { log "échec image de base"; exit 1; }
fi
if [ ! -f "$root/environments/environments.json" ]; then
  log "construction des images par cas"
  node tools/bench-code/portfolio-cli.ts prepare --registry "$registry" --template "$root/template/environment.json" \
    --output "$root/environments" > "$root/environments.log" 2>&1 || { log "échec images par cas"; exit 1; }
fi

ready=""
mkdir -p "$root/gates"
for c in integration-fieldlog regression-qutebrowser integration-parcelquote contract-nodebb transverse-nodebb; do
  image=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['environments'][sys.argv[2]]['image'])" "$root/environments/environments.json" "$c")
  smoke=$(docker run --rm --network none --entrypoint /bin/sh "$image" -c \
    '/opt/harness/.venv/bin/python -c "import sys; sys.path.insert(0, \"/opt/harness/python\"); import dill; print(sys.version.split()[0], dill.__version__)"' 2>&1 | tail -1)
  log "$c : python et dill = $smoke"
  if [ -f "$root/gates/$c/gate.json" ] || node tools/fork-check/portfolio-trial.ts gate --registry "$registry" \
      --environments "$root/environments/environments.json" --proofs "$proofs" --gates "$root/gates" --case "$c" >> "$root/gates.log" 2>&1; then
    ready="$ready $c"; log "$c : porte verte"
  else log "$c : porte refusée, cas ignoré"; fi
done
[ -n "$ready" ] || { log "aucun cas prêt"; exit 1; }

run_trial() { # case mode label
  out="$root/runs/$3-$1-$2"
  [ -e "$out" ] && return 0
  mkdir -p "$root/runs"
  wait_ram || return 1
  [ "$(date +%s)" -ge "$deadline" ] && return 1
  log "début $3 $1 $2 (mémoire libre $(free_pct)%)"
  env -u OPENCODE_GO_API_KEY -u OPENCODE_API_KEY CODEBENCH_DELEGATION="$2" \
    node --env-file-if-exists=.env.local tools/fork-check/portfolio-trial.ts run --registry "$registry" \
    --environments "$root/environments/environments.json" --gates "$root/gates" --case "$1" --output "$out" \
    --timeout-ms 1800000 > "$out.log" 2>&1 &
  pid=$!; low=0
  while kill -0 "$pid" 2>/dev/null; do
    sleep 20
    if [ "$(free_pct)" -lt 10 ]; then low=$((low + 1)); else low=0; fi
    if [ "$low" -ge 3 ]; then log "mémoire libre < 10% depuis une minute : arrêt de $3 $1 $2"; kill -TERM "$pid"; low=0; fi
  done
  wait "$pid"
  log "fin $3 $1 $2 : $(tail -1 "$out.log" | cut -c1-200)"
}

for pass in 1 2 3; do
  i=0
  for c in $ready; do
    # Rotate the mode order per case and per pass, fixed before any result.
    case $(( (i + pass - 1) % 3 )) in 0) order="free fork spawn";; 1) order="fork spawn free";; *) order="spawn free fork";; esac
    for m in $order; do
      run_trial "$c" "$m" "r$pass" || { log "échéance atteinte"; exit 0; }
    done
    i=$((i + 1))
  done
done
log "matrice terminée"

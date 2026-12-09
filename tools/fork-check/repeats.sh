#!/bin/sh
# Exploratory campaign for the fork prototype: rebuild, offline gate, then alternate fork/spawn trials
# so drift over time hits both modes. Usage, from the repository root: sh tools/fork-check/repeats.sh TAG PROOFS
# TAG names the output folders; PROOFS is an existing offline-proof folder. Uses the key in .env.local.
set -eu
tag="$1"; proofs="$2"
environment="benchmark-results/${tag}-environment"
gate="benchmark-results/${tag}-gate"
node tools/bench-code/cli.ts prepare --output "${environment}" > /dev/null
echo "=== image construite"
node tools/bench-code/cli.ts check --environment "${environment}/environment.json" --proofs "${proofs}" \
  --output "${gate}" --cases correction --adapters local --profile native | grep -c '"passed": true'
echo "=== porte verte"
set +e
for run in 1 2 3; do
  for mode in fork spawn; do
    echo "=== ${mode} r${run}"
    env -u OPENCODE_GO_API_KEY -u OPENCODE_API_KEY CODEBENCH_DELEGATION="${mode}" \
      node --env-file-if-exists=.env.local tools/bench-code/cli.ts run \
      --profile native --cases correction --adapters local --compaction off \
      --navigation-timeout-ms 900000 --correction-timeout-ms 900000 \
      --environment "${environment}/environment.json" --gate "${gate}/gate.json" \
      --runs 1 --output "benchmark-results/${tag}-${mode}-r${run}" 2>&1 | tail -3
  done
done

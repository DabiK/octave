import { freezeInputs, sha256 } from "../bench/inputs.ts";
import { profilePolicy, profileSha256 } from "./profile.ts";
import type { CodeProfile } from "./profile.ts";

/** Host runner, transport, parsers and graders are frozen along with the image runtime. */
export async function benchmarkSources() {
  const paths = [
    ...["cli", "campaign", "preflight", "build-environment", "specs", "profile", "provenance", "model-access", "local-worker", "navigation", "patch-grader", "score", "gateway", "docker", "registry", "custom-grader", "portfolio", "portfolio-environment", "portfolio-cli", "transcript-privacy", "portfolio-reserve-proofs", "mode", "solo-proof"].map(n => `tools/bench-code/${n}.ts`),
    "tools/bench-code/syntax-grade.py", "tools/bench-code/environment/Dockerfile",
    ...["adapters", "inputs", "process", "parsers", "runner", "report", "types", "local-trace"].map(n => `tools/bench/${n}.ts`),
  ].sort();
  const files = (await freezeInputs(new URL("../../", import.meta.url).pathname, paths)).map(({ data: _data, ...file }) => file);
  return { files, sha256: sha256(JSON.stringify(files)) };
}
export function configurationIdentity(profile: CodeProfile, sourceSha256: string, configuration: object) {
  const policy = profilePolicy(profile), policyHash = profileSha256(profile);
  return { profile, profilePolicy: policy, profileSha256: policyHash, benchmarkSourcesSha256: sourceSha256,
    configurationSha256: sha256(JSON.stringify({ policy, policyHash, sourceSha256, configuration })) };
}

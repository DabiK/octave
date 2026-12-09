import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { freezeInputs, copyInputs, sha256 } from '../bench/inputs.ts';
import { DockerScope } from './docker.ts';
import { redactor } from '../bench/process.ts';

export interface CustomCase {
  schemaVersion: 1; kind: 'custom-integration-v1'; id: string; repo: string; language: 'python' | 'javascript'; revision: string;
  candidateFiles: { path: string; sha256: string; bytes: number }[];
  verifierFiles: { path: string; sha256: string; bytes: number }[];
  promptSha256: string; oracleSha256: string; licenseSha256: string;
}
export interface CustomGrade {
  grader: 'custom-pristine-v1'; status: 'resolved' | 'unresolved' | 'error'; reward: 0 | 1 | null;
  requiredTests: number; passedRequired: number; patchSha256: string; manifestSha256: string;
  durationMs: number; exitCode: number | null; error: string | null; image: string; artifacts: Record<string,string>;
}
export async function loadCustom(manifest: string) {
  const raw = await readFile(manifest, 'utf8'), task: CustomCase = JSON.parse(raw), root = resolve(manifest, '..');
  if (task.schemaVersion !== 1 || task.kind !== 'custom-integration-v1' || !/^integration-[a-z]+$/.test(task.id)
    || !['python','javascript'].includes(task.language) || !/^[a-f0-9]{64}$/.test(task.revision)
    || !task.candidateFiles?.length || !task.verifierFiles?.length) throw new Error('Invalid custom case');
  const inputs = await freezeInputs(join(root, 'candidate'), task.candidateFiles.map(f=>f.path));
  const verifiers = await freezeInputs(join(root, 'verifier'), task.verifierFiles.map(f=>f.path));
  for (const [files, expected] of [[inputs,task.candidateFiles],[verifiers,task.verifierFiles]] as const) for (const f of files) {
    const meta=expected.find(m=>m.path===f.path)!;
    if (f.sha256!==meta.sha256 || f.bytes!==meta.bytes) throw new Error('Custom source/verifier integrity mismatch');
  }
  const prompt = await readFile(join(root,'prompt.txt'),'utf8'), oracle = await readFile(join(root,'oracle.patch'),'utf8');
  if(sha256(prompt)!==task.promptSha256 || sha256(oracle)!==task.oracleSha256 || sha256(await readFile(join(root,'LICENSE')))!==task.licenseSha256)
    throw new Error('Custom prompt/oracle/license hash mismatch');
  return { task, root, prompt, oracle, inputs, verifiers, manifestSha256:sha256(raw) };
}
export async function gradeCustom(manifest: string, image: string, patch: string, output: string, options: {signal?: AbortSignal; expectedManifestSha256?: string} = {}): Promise<CustomGrade> {
  const custom = await loadCustom(manifest);
  if(!/^sha256:[a-f0-9]{64}$/.test(image) || (options.expectedManifestSha256 && options.expectedManifestSha256!==custom.manifestSha256)) throw new Error('Pinned custom image/manifest mismatch');
  await mkdir(output,{mode:0o700});
  const scope = await DockerScope.create(), name=scope.name(), clean=redactor(process.env), started=performance.now();
  const result: CustomGrade={grader:'custom-pristine-v1',status:'error',reward:null,requiredTests:2,passedRequired:0,patchSha256:sha256(patch),manifestSha256:custom.manifestSha256,durationMs:0,exitCode:null,error:null,image,artifacts:{}};
  try {
    await writeFile(join(scope.state,'model.patch'),patch,{mode:0o444});await copyInputs(custom.verifiers,join(scope.state,'verifier'));
    // Verifier lives outside candidate sources. Both checks run in a new offline Linux container.
    const checks=custom.task.language==='python'
      ? ['python3 -m unittest discover -s /app/tests','python3 /verifier/test_contract.py']
      : ['node --test /app/tests/*.test.mjs','node --test /verifier/test_contract.mjs'];
    const command='set -eu; cd /app; if test -s /tmp/model.patch; then git -c safe.directory=/app -c core.hooksPath=/dev/null apply --check /tmp/model.patch && git -c safe.directory=/app -c core.hooksPath=/dev/null apply /tmp/model.patch; fi; set +e; '+
      checks.map((c,i)=>`${c}; r${i}=$?`).join('; ')+`; printf '{"regression":%s,"contract":%s}\\n' "$r0" "$r1" > /tmp/checks.json; test "$r0" = 0 && test "$r1" = 0`;
    scope.must(await scope.call(['create','--init','--name',name,'--platform','linux/amd64','--network','none','--cap-drop','ALL','--security-opt','no-new-privileges','--cpus','2','--memory','4g','--entrypoint','/bin/bash',image,'-c',command]));
    scope.must(await scope.call(['cp',join(scope.state,'model.patch'),`${name}:/tmp/model.patch`]));scope.must(await scope.call(['cp',join(scope.state,'verifier'),`${name}:/verifier`]));
    const proc=await scope.call(['start','--attach',name],120000,options.signal);result.exitCode=proc.exitCode;
    await writeFile(join(output,'stdout.txt'),clean(proc.stdout),{mode:0o600});await writeFile(join(output,'stderr.txt'),clean(proc.stderr),{mode:0o600});
    if(proc.timedOut || proc.interrupted || proc.spawnError || proc.truncated) throw new Error('Custom grader execution incomplete');
    scope.must(await scope.call(['cp',`${name}:/tmp/checks.json`,join(output,'checks.json')]));
    const checksResult=JSON.parse(await readFile(join(output,'checks.json'),'utf8'));
    if(!['regression','contract'].every(k=>Number.isSafeInteger(checksResult[k]) && checksResult[k]>=0)) throw new Error('Malformed custom grader evidence');
    result.passedRequired=Object.values(checksResult).filter(v=>v===0).length;
    result.reward=result.passedRequired===2 ? 1:0;result.status=result.reward?'resolved':'unresolved';
  } catch(error) {result.error=clean(error instanceof Error ? error.message:'Custom grader failure');}
  finally {await scope.close();result.durationMs=performance.now()-started;}
  for(const f of ['stdout.txt','stderr.txt','checks.json']) {try {result.artifacts[f]=sha256(await readFile(join(output,f)));}catch{}}
  await writeFile(join(output,'grade.json'),JSON.stringify(result,null,2)+'\n',{mode:0o600});return result;
}

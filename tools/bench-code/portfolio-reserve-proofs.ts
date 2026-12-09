import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { loadRegistry } from './registry.ts';
import { loadPatchCase, gradePatch } from './patch-grader.ts';
import { loadNavigation, gradeNavigation } from './navigation.ts';
import { DockerScope } from './docker.ts';

/** Offline verifier controls only. Never builds/starts an agent image or sends a model request. */
export async function reserveProofs(registryPath:string,output:string,signal?:AbortSignal) {
  const loaded=await loadRegistry(registryPath);await mkdir(output,{mode:0o700});
  const records: {caseId:string;manifestSha256:string;positive:string;negative:string;candidateCalls:0}[]=[];
  for(const entry of loaded.registry.cases.filter(c=>c.partition==='reserve')) {
    signal?.throwIfAborted();
    const manifest=resolve(loaded.root,entry.manifest),folder=join(output,entry.id);await mkdir(folder,{mode:0o700});
    if(entry.kind==='repoqa-files-ast-v1') {
      const nav=await loadNavigation(manifest);
      const positive=await gradeNavigation('```python\n'+JSON.parse(nav.gold).function.trimEnd()+'\n```',nav.gold,signal);
      const negative=await gradeNavigation('',nav.gold,signal);
      await writeFile(join(folder,'controls.json'),JSON.stringify({manifestSha256:nav.manifestSha256,positive,negative,candidateCalls:0},null,2)+'\n');
      records.push({caseId:entry.id,manifestSha256:nav.manifestSha256,positive:positive.status,negative:negative.status,candidateCalls:0});
      if(positive.status!=='correct' || negative.status!=='invalid_format') throw new Error('Reserved syntax verifier control failed');
    } else if(entry.kind==='swe-pro-v2') {
      const task=await loadPatchCase(manifest),scope=await DockerScope.create();
      try {scope.must(await scope.call(['pull','--platform','linux/amd64',task.task.image],1800000,signal));}
      finally {await scope.close();}
      const negative=await gradePatch(manifest,'',join(folder,'empty'),{signal,expectedManifestSha256:task.manifestSha256});
      // The reference is read as opaque bytes here and passed only to a fresh offline verifier.
      const positive=await gradePatch(manifest,await readFile(join(task.root,'solution/gold_patch.diff'),'utf8'),join(folder,'oracle'),{signal,expectedManifestSha256:task.manifestSha256});
      records.push({caseId:entry.id,manifestSha256:task.manifestSha256,positive:positive.status,negative:negative.status,candidateCalls:0});
      if(positive.status!=='resolved' || negative.status!=='unresolved') throw new Error(`Reserved verifier control failed: ${entry.id}; no candidate executed`);
    } else throw new Error('Unexpected reserved custom task');
  }
  await writeFile(join(output,'reserve-proofs.json'),JSON.stringify({schemaVersion:1,registrySha256:loaded.sha256,candidateCalls:0,records},null,2)+'\n');
  return records;
}

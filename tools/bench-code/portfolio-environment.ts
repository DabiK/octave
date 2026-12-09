import { mkdir, readFile, writeFile, cp, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { runProcess } from '../bench/process.ts';
import { loadEnvironment } from './campaign.ts';
import { loadRegistry, selectActive } from './registry.ts';
import { loadPatchCase } from './patch-grader.ts';
import { loadCustom } from './custom-grader.ts';
import { copyInputs, sha256 } from '../bench/inputs.ts';

/** Reuse the released runtime/CLI installation byte-for-byte, with a different case base. */
export async function buildPortfolioEnvironment(registryPath: string, templatePath: string, output: string, signal?: AbortSignal) {
  const loaded=await loadRegistry(registryPath), template=await loadEnvironment(templatePath);
  output=resolve(output);await mkdir(output,{mode:0o700,recursive:true});
  const state=await mkdtemp(join(tmpdir(),'codebench-portfolio-build-'));
  const env={PATH:process.env.PATH,HOME:state,LANG:'C.UTF-8'};
  const call=async(args:string[],log?:string,timeout=30000)=>{
    const p=await runProcess({command:'/usr/local/bin/docker',args,cwd:state,env},timeout,signal);
    if(log) await writeFile(join(output,log),p.stdout+p.stderr,{mode:0o600});
    if(p.exitCode!==0 || p.spawnError || p.timedOut || p.interrupted || p.truncated) throw new Error(p.stderr.slice(-2500)||'Portfolio image operation failed');
    return p;
  };
  const toolchainTag=`codebench-portfolio-toolchain:${template.env.images.agent.slice(7)}`;
  const navigationTag=`codebench-portfolio-navigation:${template.env.images.navigation.slice(7)}`;
  const result:{schemaVersion:1;registrySha256:string;templateSha256:string;environments:Record<string,{path:string;sha256:string;image:string}>}={schemaVersion:1,registrySha256:loaded.sha256,templateSha256:template.hash,environments:{}};
  try {
    await call(['tag',template.env.images.agent,toolchainTag]);await call(['tag',template.env.images.navigation,navigationTag]);
    // Build only active cases. Reserve inputs/verifiers are never added to these contexts.
    for(const entry of selectActive(loaded.registry,loaded.registry.cases.filter(c=>c.partition==='active').map(c=>c.id))) {
      signal?.throwIfAborted();
      const folder=join(output,entry.id);
      let previousRaw:string|null=null;
      try {previousRaw=await readFile(join(folder,'environment.json'),'utf8');} catch(error) {if(!(error && typeof error==='object' && 'code' in error && error.code==='ENOENT')) throw error;}
      if(previousRaw!==null) {
        const previous=JSON.parse(previousRaw),pinned=await loadEnvironment(join(folder,'environment.json'));
        if(previous.portfolio?.caseId!==entry.id || previous.portfolio?.registrySha256!==loaded.sha256 || previous.portfolio?.templateEnvironmentSha256!==template.hash || previous.portfolio?.manifestSha256!==entry.manifestSha256) throw new Error('Completed case image does not match this exact preparation');
        const image=entry.kind==='repoqa-files-ast-v1'?pinned.env.images.navigation:pinned.env.images.agent;
        await call(['image','inspect',image]);
        result.environments[entry.id]={path:join(folder,'environment.json'),sha256:pinned.hash,image};
        continue;
      }
      await mkdir(folder,{mode:0o700});
      let image=template.env.images.navigation;
      if(entry.kind!=='repoqa-files-ast-v1') {
        const context=join(state,entry.id);await mkdir(context);
        const manifest=resolve(loaded.root,entry.manifest);
        let dockerfile='';
        if(entry.kind==='custom-integration-v1') {
          const custom=await loadCustom(manifest);await copyInputs(custom.inputs,join(context,'candidate'));
          dockerfile=`FROM ${navigationTag}\nUSER root\nCOPY --chown=1000:1000 candidate/ /app/\n`;
        } else {
          const patch=await loadPatchCase(manifest);
          dockerfile=`FROM node:24.12.0-bookworm-slim@sha256:6d8047885b91084ceff824c02950be237dafcbfd3d1b6e69d49c919868e806be AS node\n${entry.id==='contract-nodebb'?'FROM python:3.11.13-slim-bullseye@sha256:9e25f400253a5fa3191813d6a67eb801ca1e6f012b3bd2588fa6920b59e3eba6 AS runtime-python\n':''}FROM ${toolchainTag} AS toolchain\nFROM ${patch.task.image}\nUSER root\nCOPY --from=node /usr/local/ /usr/local/\nCOPY --from=toolchain /opt/cli/ /opt/cli/\nCOPY --from=toolchain /opt/harness/ /opt/harness/\nRUN apt-get update && apt-get install -y --no-install-recommends --no-upgrade ripgrep ca-certificates && rm -rf /var/lib/apt/lists/* \\\n    && ln -sf /opt/cli/node_modules/.bin/codex /usr/local/bin/codex \\\n    && ln -sf /opt/cli/node_modules/.bin/opencode /usr/local/bin/opencode \\\n    && ln -sf /opt/cli/node_modules/.bin/claude /usr/local/bin/claude \\\n    && ln -sf "$(command -v python3)" /opt/harness/.venv/bin/python \\\n    && (getent passwd 1000 >/dev/null || useradd --uid 1000 --create-home --shell /bin/bash agent) \\\n    && rm -rf /tests /solution /build.sh /preprocess.sh \\\n    && mkdir -p /state && chown 1000:1000 /state\n`
            // Fork prototype: dill next to the harness modules, whatever Python the project image uses.
            +`COPY --from=toolchain /usr/local/lib/python3.11/site-packages/dill /opt/harness/python/dill\n`;
        }
        dockerfile+=`RUN chown 0:0 /app && chmod -R u+rwX /app && cd /app && rm -rf .git && git init -q && git add -f . \\\n    && git -c user.name=Codebench -c user.email=codebench@invalid commit -qm 'Frozen portfolio candidate base' \\\n    && git config core.hooksPath /dev/null && chown -R 1000:1000 /app\nUSER 1000:1000\nWORKDIR /app\nENTRYPOINT []\n`;
        if(['regression-qutebrowser','contract-nodebb'].includes(entry.id)) {
          const pythonStage=entry.id==='contract-nodebb'?'runtime-python':'toolchain';
          // Keep each project Python intact; the released REPL requires its own Python 3.11 (-P).
          dockerfile+=`USER root\nCOPY --from=${pythonStage} /usr/local/bin/python3.11 /opt/runtime-python/bin/python3.11\nCOPY --from=${pythonStage} /usr/local/lib/python3.11 /opt/runtime-python/lib/python3.11\nCOPY --from=${pythonStage} /usr/local/lib/libpython3.11.so.1.0 /opt/runtime-python/lib/libpython3.11.so.1.0\nRUN ln -sf /opt/runtime-python/bin/python3.11 /opt/harness/.venv/bin/python\nUSER 1000:1000\n`;
        }
        await writeFile(join(context,'Dockerfile'),dockerfile);await writeFile(join(folder,'Dockerfile'),dockerfile,{mode:0o600});
        await call(['build','--platform','linux/amd64','--iidfile',join(context,'image.id'),context],`${entry.id}.build.log`,1800000);
        image=(await readFile(join(context,'image.id'),'utf8')).trim();
        if(!/^sha256:[a-f0-9]{64}$/.test(image)) throw new Error('Invalid candidate image ID');
      }
      for(const file of ['source-snapshot.json','cli-package-lock.json']) await cp(join(dirname(resolve(templatePath)),file),join(folder,file));
      const evidence={...template.env,images:{...template.env.images,agent:image},portfolio:{caseId:entry.id,registrySha256:loaded.sha256,templateEnvironmentSha256:template.hash,manifestSha256:entry.manifestSha256}};
      const path=join(folder,'environment.json');await writeFile(path,JSON.stringify(evidence,null,2)+'\n',{mode:0o600});
      const pinned=await loadEnvironment(path);result.environments[entry.id]={path,sha256:pinned.hash,image};
      const p=await call(['image','inspect',image]);await writeFile(join(folder,'image-inspect.json'),p.stdout,{mode:0o600});
      // Declared runtime versions and all installed package versions are retained without provider calls.
      await call(['run','--rm','--init','--network','none','--cap-drop','ALL','--security-opt','no-new-privileges','--entrypoint','/bin/bash',image,'-c','node --version; python3 --version; rg --version; dpkg-query -W'],`${entry.id}.versions.txt`,60000);
    }
    await writeFile(join(output,'environments.json'),JSON.stringify(result,null,2)+'\n',{mode:0o600});
    return result;
  } finally {await rm(state,{recursive:true,force:true});}
}

import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DockerScope } from "../tools/bench-code/docker.ts";
import { makeCodeSpec } from "../tools/bench-code/specs.ts";
import { runProcess } from "../tools/bench/process.ts";

test("OFFLINE native four-CLI transport capture: exact route/model, session and identity through isolated gateway", {
  skip: !process.env.CODEBENCH_TEST_IMAGE || !process.env.CODEBENCH_TEST_GATEWAY_IMAGE,
}, async () => {
  const scope = await DockerScope.create();
  const output = process.env.CODEBENCH_TRANSPORT_OUTPUT ? resolve(process.env.CODEBENCH_TRANSPORT_OUTPUT) : null;
  if (output) await mkdir(output, { mode: 0o700 });
  try {
    scope.must(await scope.call(["network", "create", "--internal", scope.network]));
    scope.names.add(scope.gateway);
    const fixture = `import {createServer} from 'node:http';
import {AsyncLocalStorage} from 'node:async_hooks';
import {gatewayHandler} from '/gateway.ts';
const context=new AsyncLocalStorage();
const emit=row=>console.log(JSON.stringify(row));
const sessionNames=['x-opencode-session','session-id','thread-id','session_id','conversation_id','x-session-id','x-claude-code-session-id'];
const handler=gatewayHandler({key:'fixture-upstream-key-only',model:'deepseek-v4.1-flash',observeRejection:emit,
 transport:async(url,options)=>{
  const incoming=context.getStore().headers, outgoing=new Headers(options.headers);
  const sessions=sessionNames.filter(k=>typeof incoming[k]==='string');
  const metadata=[...sessionNames,'x-session-affinity','x-opencode-project','x-opencode-client','x-opencode-session-id','x-opencode-parent-session-id','x-parent-session-id',
    'x-codex-window-id','x-codex-turn-metadata','x-codex-beta-features','x-client-request-id','anthropic-version','anthropic-beta','x-app'].filter(k=>typeof incoming[k]==='string');
  const data=JSON.parse(options.body), requestedEffort=data.reasoning_effort??data.reasoning?.effort??data.output_config?.effort;
  emit({type:'upstream_fixture',routeKnown:['/inference/go/openai/v1/responses','/inference/go/anthropic/v1/messages','/inference/go/openai/v1/chat/completions'].includes(new URL(url).pathname),
   modelMatches:data.model==='deepseek-v4.1-flash',effort:['max','xhigh','high','medium','low','none'].includes(requestedEffort)?requestedEffort:'unreported',sessionNames:sessions,
   sessionPreserved:sessions.length>0&&sessions.every(k=>outgoing.get(k)===incoming[k]),
   metadataPreserved:metadata.every(k=>outgoing.get(k)===incoming[k]),
   identityPreserved:!!incoming['user-agent']&&outgoing.get('user-agent')===incoming['user-agent'],
   authIsolated:outgoing.get('authorization')==='Bearer fixture-upstream-key-only'&&incoming.authorization!==outgoing.get('authorization')});
  return new Response(JSON.stringify({error:{message:'controlled-offline-transport-fixture',type:'test_error'}}),{status:400,headers:{'content-type':'application/json','x-request-id':'fixture-response'}});
 }});
createServer((req,res)=>context.run(req,()=>{
 let body='';req.on('data',chunk=>{if(body.length<1000000)body+=chunk});req.on('end',()=>{let modelMatches=false;try{modelMatches=JSON.parse(body).model==='deepseek-v4.1-flash'}catch{}
 emit({type:'ingress_fixture',routeKnown:['/openai/v1/responses','/anthropic/v1/messages','/anthropic/v1/messages?beta=true','/openai/v1/chat/completions'].includes(req.url),routeVariant:req.url==='/anthropic/v1/messages?beta=true'?'anthropic-beta':null,modelMatches,headerNames:Object.keys(req.headers).slice(0,100)});});
 void handler(req,res);
})).listen(8080,'0.0.0.0');`;
    await writeFile(join(scope.state, "gateway-fixture.mjs"), fixture, { mode: 0o644 });
    scope.must(await scope.call(["create", "--name", scope.gateway, "--platform", "linux/amd64", "--network", scope.network, "--network-alias", "gateway",
      "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--entrypoint", "node", process.env.CODEBENCH_TEST_GATEWAY_IMAGE!, "/tmp/gateway-fixture.mjs"]));
    scope.must(await scope.call(["cp", join(scope.state, "gateway-fixture.mjs"), `${scope.gateway}:/tmp/gateway-fixture.mjs`]));
    scope.must(await scope.call(["start", scope.gateway]));
    scope.must(await scope.call(["exec", scope.gateway, "node", "--input-type=module", "-e", "for(let i=0;i<50;i++){try{await fetch('http://127.0.0.1:8080/health');process.exit(0)}catch{}await new Promise(r=>setTimeout(r,100))}process.exit(1)"]));
    let cursor = scope.must(await scope.call(["logs", scope.gateway])).stdout.trim().split("\n").filter(Boolean).length;
    const findings: { adapter: string; valid: boolean; rows: Record<string, unknown>[] }[] = [];
    for (const adapter of ["codex", "opencode", "claude", "local"] as const) {
      const name = scope.name();
      const spec = await makeCodeSpec(adapter, "deepseek-v4.1-flash", join(scope.state, name), false, "off", `fixture-${adapter}`);
      const env = Object.entries(spec.env).filter((entry): entry is [string, string] => entry[1] !== undefined).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
      scope.must(await scope.call(["create", "--name", name, "--platform", "linux/amd64", "--network", scope.network, "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
        ...env, process.env.CODEBENCH_TEST_IMAGE!, "/bin/bash", "-c", "mkdir -p /state/{config,data,cache,state,codex,claude}; exec tail -f /dev/null"]));
      scope.must(await scope.call(["start", name]));
      const fixtureArgs = adapter === "opencode" ? [...spec.args, "--log-level", "debug", "--print-logs"] : spec.args;
      const p = await runProcess({ command: scope.docker, args: ["exec", "-i", name, spec.command, ...fixtureArgs], cwd: scope.state, env: scope.env,
        stdin: "Offline transport fixture only." }, 20_000);
      await scope.call(["kill", name]);
      const lines = scope.must(await scope.call(["logs", scope.gateway])).stdout.trim().split("\n").filter(Boolean);
      const rows: Record<string, unknown>[] = lines.slice(cursor).map(line => JSON.parse(line)); cursor = lines.length;
      const ingress = rows.filter(r => r.type === "ingress_fixture"), forwarded = rows.filter(r => r.type === "upstream_fixture");
      const valid = ingress.some(r => r.routeKnown && r.modelMatches) && forwarded.some(r => r.routeKnown && r.modelMatches && r.sessionPreserved && r.metadataPreserved && r.identityPreserved && r.authIsolated
        && (adapter !== "opencode" || r.effort === "max"));
      findings.push({ adapter, valid, rows });
      if (output) {
        await writeFile(join(output, `${adapter}.transport.json`), JSON.stringify({ fixture: true, adapter, valid, rows, exitCode: p.exitCode, timedOut: p.timedOut }, null, 2));
        await writeFile(join(output, `${adapter}.stdout.txt`), p.stdout); await writeFile(join(output, `${adapter}.stderr.txt`), p.stderr);
      }
      await scope.call(["rm", "--force", name]); scope.names.delete(name);
    }
    assert.ok(findings.every(f => f.valid), JSON.stringify(findings));
  } finally { await scope.close(); }
});

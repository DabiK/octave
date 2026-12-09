import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, mkdir, writeFile, mkdtemp, rm, cp } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { loadRegistry, selectActive, validateRegistry } from '../tools/bench-code/registry.ts';
import type { Registry } from '../tools/bench-code/registry.ts';
import { balancedPlan, normalizedCost, claimPortfolioCampaign } from '../tools/bench-code/portfolio.ts';
import { emptyMetrics } from '../tools/bench/types.ts';
import { sha256 } from '../tools/bench/inputs.ts';
import { ARM_IDS, assertModeGate } from '../tools/bench-code/mode.ts';
import { makeCodeSpec } from '../tools/bench-code/specs.ts';
import { publicTranscript } from '../tools/bench-code/transcript-privacy.ts';
import { parseEvents } from '../tools/bench/parsers.ts';
const REGISTRY=new URL('../tools/bench-code/cases/portfolio-2026-12-08/registry.json',import.meta.url).pathname;

test('portfolio contains exactly ten new cases, six active/four held out across all five families',async()=>{
 const {registry}=await loadRegistry(REGISTRY);
 assert.equal(registry.cases.length,10);
 const ids=registry.cases.filter(c=>c.partition==='active').map(c=>c.id);
 assert.equal(ids.length,6);assert.equal(new Set(selectActive(registry,ids).map(c=>c.family)).size,5);
 const invalid=(change:(r:Registry)=>void)=>{const copy=structuredClone(registry);change(copy);assert.throws(()=>validateRegistry(copy));};
 invalid(r=>{r.cases[0]!.partition='reserve';});
 invalid(r=>{r.cases[0]!.repo='psf/black';});
 invalid(r=>{r.cases[0]!.family='navigation';});
 invalid(r=>{r.cases[0]!.manifestSha256='bad';});
 invalid(r=>{for(const entry of r.cases) entry.repo='one/repo';});
 assert.throws(()=>selectActive(registry,['all']),/refused/);
 assert.throws(()=>selectActive(registry,[ids[0]!,ids[0]!]),/unique/);
 for(const c of registry.cases.filter(c=>c.partition==='reserve')) assert.throws(()=>selectActive(registry,[c.id]),/reserved/);
});
test('registry rejects a changed manifest and changed asset before any candidate is started',async()=>{
 const registry:Registry=JSON.parse(await readFile(REGISTRY,'utf8')),first=registry.cases[0]!;
 const root=await mkdtemp(join(tmpdir(),'portfolio-integrity-'));
 try {
  await writeFile(join(root,'registry.json'),JSON.stringify(registry));
  const source=dirname(REGISTRY);
  for(const a of first.assets) {await mkdir(dirname(join(root,a.path)),{recursive:true});await cp(join(source,a.path),join(root,a.path));}
  await writeFile(join(root,first.manifest),'changed');
  await assert.rejects(loadRegistry(join(root,'registry.json')),/manifest hash mismatch/);
  await cp(join(source,first.manifest),join(root,first.manifest));
  const asset=first.assets.find(a=>a.path!==first.manifest)!;
  await writeFile(join(root,asset.path),'changed');
  await assert.rejects(loadRegistry(join(root,'registry.json')),/asset hash mismatch/);
 } finally {await rm(root,{recursive:true,force:true});}
});
test('one frozen plan produces exactly 30 unique combinations with rotated client order',()=>{
 const ids=['a','b','c','d','e','f'],plan=balancedPlan(ids);
 assert.equal(plan.length,30);assert.equal(new Set(plan.map(r=>r.caseId+'/'+r.armId)).size,30);
 for(const armId of ARM_IDS) assert.equal(plan.filter(e=>e.armId===armId).length,6);
 for(const [index,id] of ids.entries()) {const xs=plan.filter(r=>r.caseId===id);assert.equal(xs.findIndex(r=>r.armId==='local-normal')<xs.findIndex(r=>r.armId==='local-solo'),index%2===0);}
 assert.throws(()=>balancedPlan(['a','a','c','d','e','f']));
});
test('permanent campaign claim prevents repeating the same plan under a new output directory',async()=>{
 const root=await mkdtemp(join(tmpdir(),'portfolio-claim-'));
 try {
  const plan=join(root,'plan.json');await writeFile(plan,'fixture');
  const ledger=await claimPortfolioCampaign(plan,join(root,'first'),sha256('fixture'),join(root,'fixed-ledger'));
  await assert.rejects(claimPortfolioCampaign(join(root,'elsewhere/plan.json'),join(root,'second'),sha256('fixture'),join(root,'fixed-ledger')),/EEXIST/);
  assert.equal(JSON.parse(await readFile(join(ledger,'campaign.claim.json'),'utf8')).output,join(root,'first'));
 } finally {await rm(root,{recursive:true,force:true});}
});
test('public cost uses total minus cached input and normalized output, with missing usage unknown',()=>{
 const tokens={...emptyMetrics().tokens,input:1000000,cacheRead:200000,cacheWrite:0,output:10000,reasoning:4000,inputIncludingCache:1000000,outputIncludingReasoning:10000,inputSemantics:'includes-cache' as const,reasoningSemantics:'subset-of-output' as const};
 const cost=normalizedCost(tokens);assert.equal(cost.fresh,800000);assert.ok(Math.abs(cost.offPeakUsd!-.1266)<1e-12);assert.equal(cost.peakUsd,cost.offPeakUsd!*2);
 assert.equal(normalizedCost({...tokens,cacheRead:null}).offPeakUsd,null);
 assert.equal(normalizedCost({...tokens,cacheRead:1000001}).offPeakUsd,null);
 assert.equal(normalizedCost(emptyMetrics().tokens).offPeakUsd,null);
 // The native parser is the single source of reasoning semantics; no double-addition here.
 const parsed=parseEvents('codex',JSON.stringify({type:'turn.completed',usage:{input_tokens:1000,cached_input_tokens:300,output_tokens:100}}));
 assert.equal(parsed.metrics.tokens.inputIncludingCache,1000);assert.equal(normalizedCost(parsed.metrics.tokens).fresh,700);
});

test('archived transcripts omit reasoning text while preserving tool output and numeric usage',()=>{
 const raw=JSON.stringify({type:'assistant',message:{content:[{type:'thinking',thinking:'PRIVATE'},{type:'tool_use',id:'t',input:{command:'pytest'}},{type:'text',text:'done'}],usage:{reasoning:123,output:456}},reasoning_content:'PRIVATE'});
 const result=publicTranscript(raw,'jsonl');assert.ok(!result.text.includes('PRIVATE'));assert.ok(result.text.includes('pytest'));assert.equal(JSON.parse(result.text).message.usage.reasoning,123);assert.equal(result.omittedBlocks,1);assert.equal(result.omittedFields,1);
});

test('local solo policy is explicit and cannot use a normal gate or an external adapter',async()=>{
 const root=await mkdtemp(join(tmpdir(),'portfolio-mode-'));
 try {
  const normal=await makeCodeSpec('local','deepseek-v4.1-flash',join(root,'normal'),true,'on','normal','native','enabled');
  const solo=await makeCodeSpec('local','deepseek-v4.1-flash',join(root,'solo'),true,'on','solo','native','disabled');
  assert.deepEqual(normal.args,solo.args);assert.equal(normal.env.CODEBENCH_SUBAGENTS,'enabled');assert.equal(solo.env.CODEBENCH_SUBAGENTS,'disabled');
  assertModeGate('disabled','disabled');assert.throws(()=>assertModeGate('enabled','disabled'));assert.throws(()=>assertModeGate(undefined,'disabled'));
  await assert.rejects(makeCodeSpec('codex','deepseek-v4.1-flash',join(root,'external'),true,'on','fixture','native','disabled'),/local-only/);
 } finally {await rm(root,{recursive:true,force:true});}
});

test('captured solo proof rejects child contexts and delegation guidance without new provider calls',async()=>{
 const {assertSoloTrace}=await import('../tools/bench-code/solo-proof.ts');
 const root=await mkdtemp(join(tmpdir(),'portfolio-solo-proof-'));
 try {
  const metrics={...emptyMetrics(),agents:1};
  const fixture={armId:'local-solo',subagents:'disabled',trials:[{execution:{adapter:'local',metrics,trace:{status:'complete'},artifacts:{events:'events.jsonl',localTrace:'local-trace.jsonl'}}}]} as import('../tools/bench-code/campaign.ts').CodeCampaign;
  await writeFile(join(root,'events.jsonl'),JSON.stringify({type:'benchmark_capabilities',subagents:'disabled'})+'\n');
  const created={type:'agent_created',data:{agentId:'main',subagents:'disabled'}};
  const main={type:'model_input',data:{agentId:'main',purpose:'agent',context:{messages:[{role:'system',content:'Utilise Python et vérifie le travail demandé.'}]}}};
  const save=async(rows:object[])=>writeFile(join(root,'local-trace.jsonl'),rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
  await save([created,main]);assert.equal((await assertSoloTrace(fixture,root)).childModelRequests,0);
  await save([created,main,{...main,data:{...main.data,agentId:'child:1'}}]);await assert.rejects(assertSoloTrace(fixture,root),/proof failed/);
  await save([created,{...main,data:{...main.data,context:{messages:[{role:'system',content:'Utilise task.spawn pour un worker.'}]}}}]);await assert.rejects(assertSoloTrace(fixture,root),/proof failed/);
 } finally {await rm(root,{recursive:true,force:true});}
});

test('technical continuation can only claim previously untouched combinations after bound diagnosis',async()=>{
 const {validateContinuation,PUBLIC_PRICES}=await import('../tools/bench-code/portfolio.ts');
 const ids=['a','b','c','d','e','f'];
 const plan:import('../tools/bench-code/portfolio.ts').PortfolioPlan={schemaVersion:1,kind:'code-portfolio-exploration-v1',createdAt:'fixture',ledgerRoot:'fixture',registry:'fixture',registrySha256:'fixture',activeIds:ids,reserveIds:['r1','r2','r3','r4'],runs:1,model:'deepseek-v4.1-flash',profile:'native',compaction:'on',watchdogMs:900000,benchmarkSourcesSha256:'fixture',prices:PUBLIC_PRICES,entries:balancedPlan(ids).map(e=>({...e,family:'integration',environment:'fixture',gate:'fixture',configurationSha256:'fixture'}))};
 const previous:import('../tools/bench-code/portfolio.ts').PortfolioResult={schemaVersion:1,kind:'code-portfolio-exploration-v1',planSha256:'plan',plan,status:'stopped',stoppedReason:'technical fixture',claimedOrders:[1],campaigns:[]};
 const diagnostic:import('../tools/bench-code/portfolio.ts').ContinuationDiagnostic={planSha256:'plan',previousResultsSha256:'prior',sharedFailureExcluded:true,independentOrders:[3,2],reason:'Offline evidence isolates the failed client; no source changed',evidence:[{path:'probe.json',sha256:'proof'}]};
 assert.deepEqual(validateContinuation(plan,previous,diagnostic,'plan','prior').map(e=>e.order),[2,3]);
 for(const change of [{independentOrders:[1]},{independentOrders:[31]},{independentOrders:[]},{sharedFailureExcluded:false},{planSha256:'other'},{previousResultsSha256:'other'},{evidence:[]}]) assert.throws(()=>validateContinuation(plan,previous,JSON.parse(JSON.stringify({...diagnostic,...change})),'plan','prior'));
 assert.throws(()=>validateContinuation(plan,{...previous,status:'complete'},diagnostic,'plan','prior'));
});

import { readFile, mkdir, writeFile, cp } from 'node:fs/promises';
import { resolve, dirname, join, relative } from 'node:path';
import { loadRegistry, selectActive } from './registry.ts';
import type { Family } from './registry.ts';
import { runCodeCampaign, campaignIdentity, loadEnvironment, campaignCases } from './campaign.ts';
import type { CodeCampaign, CampaignConfiguration } from './campaign.ts';
import { offlinePreflight, assertGate } from './preflight.ts';
import { gradeNavigation } from './navigation.ts';
import { benchmarkSources } from './provenance.ts';
import { sha256, freezeInputs } from '../bench/inputs.ts';
import type { Adapter, Tokens } from '../bench/types.ts';
import { assertSoloTrace } from './solo-proof.ts';
import { ARMS, ARM_IDS } from './mode.ts';
import type { ArmId, SubagentsPolicy } from './mode.ts';
import { ADAPTERS } from '../bench/types.ts';

export const PORTFOLIO_WATCHDOG_MS=900000;
export const PORTFOLIO_LEDGER_ROOT=new URL('../../.harness-state/codebench-portfolio-candidate-ledger-2026-12-08/',import.meta.url).pathname;
export const PUBLIC_PRICES={source:'https://api-docs.deepseek.com/quick_start/pricing/',verifiedAt:'2026-12-08',currency:'USD',unitTokens:1000000,offPeak:{fresh:0.15,cache:0.003,output:0.60},peak:{fresh:0.30,cache:0.006,output:1.20}} as const;
export interface PortfolioPlan {
  schemaVersion:1; kind:'code-portfolio-exploration-v1'; createdAt:string; ledgerRoot:string; registry:string; registrySha256:string;
  activeIds:string[]; reserveIds:string[]; runs:1; model:'deepseek-v4.1-flash'; profile:'native'; compaction:'on'; watchdogMs:900000;
  benchmarkSourcesSha256:string; prices:typeof PUBLIC_PRICES;
  entries:{order:number;caseId:string;family:Family;armId:ArmId;adapter:Adapter;mode:'normal'|'solo'|'native';subagents:'enabled'|'disabled'|'client-native';environment:string;gate:string;configurationSha256:string}[];
}
export function balancedPlan(caseIds:string[]) {
  if(caseIds.length!==6 || new Set(caseIds).size!==6) throw new Error('Exactly six cases required');
  return caseIds.flatMap((caseId,i)=>{
    const arms=ARM_IDS.map((_,j)=>ARM_IDS[(i+j)%ARM_IDS.length]!);
    const normal=arms.indexOf('local-normal'),solo=arms.indexOf('local-solo');
    // Alternate on/off precedence while rotating all five arms, fixed before measurement.
    if((normal<solo)!==(i%2===0)) [arms[normal],arms[solo]]=[arms[solo]!,arms[normal]!];
    return arms.map((armId,j)=>({order:i*5+j+1,caseId,armId,...ARMS[armId]}));
  });
}
export function normalizedCost(tokens:Tokens) {
  const total=tokens.inputIncludingCache,cache=tokens.cacheRead,out=tokens.outputIncludingReasoning;
  if(total===null || cache===null || out===null || [total,cache,out].some(v=>!Number.isFinite(v)||v<0) || cache>total) return {fresh:null,cache,outputIncludingReasoning:out,offPeakUsd:null,peakUsd:null};
  const fresh=total-cache;
  const cost=(p:{fresh:number;cache:number;output:number})=>(fresh*p.fresh+cache*p.cache+out*p.output)/1000000;
  return {fresh,cache,outputIncludingReasoning:out,offPeakUsd:cost(PUBLIC_PRICES.offPeak),peakUsd:cost(PUBLIC_PRICES.peak)};
}
function configuration(plan:PortfolioPlan,entry:PortfolioPlan['entries'][number]):CampaignConfiguration {
  const family=entry.family;
  return {environment:entry.environment,adapters:[entry.adapter],armId:entry.armId,subagents:entry.adapter==='local'?(entry.armId==='local-solo'?'disabled':'enabled'):undefined,portfolio:{registry:plan.registry,caseId:entry.caseId},cases:[family==='navigation'?'navigation':'correction'],profile:'native',compaction:'on',navigationTimeoutMs:PORTFOLIO_WATCHDOG_MS,correctionTimeoutMs:PORTFOLIO_WATCHDOG_MS};
}
export async function makePortfolioPlan(registryPath:string,environmentsPath:string,proofs:string,gates:string,output:string,signal?:AbortSignal) {
  const loaded=await loadRegistry(registryPath),envs=JSON.parse(await readFile(environmentsPath,'utf8'));
  const activeIds=['navigation-ciphey','regression-qutebrowser','contract-nodebb','integration-parcelquote','transverse-nodebb','integration-fieldlog'];
  selectActive(loaded.registry,activeIds);
  if(envs.registrySha256!==loaded.sha256) throw new Error('Environment portfolio registry mismatch');
  const plan:PortfolioPlan={schemaVersion:1,kind:'code-portfolio-exploration-v1',createdAt:new Date().toISOString(),ledgerRoot:PORTFOLIO_LEDGER_ROOT,registry:resolve(registryPath),registrySha256:loaded.sha256,activeIds,reserveIds:loaded.registry.cases.filter(c=>c.partition==='reserve').map(c=>c.id),runs:1,model:'deepseek-v4.1-flash',profile:'native',compaction:'on',watchdogMs:PORTFOLIO_WATCHDOG_MS,benchmarkSourcesSha256:(await benchmarkSources()).sha256,prices:PUBLIC_PRICES,entries:[]};
  await mkdir(gates,{mode:0o700});
  for(const id of activeIds) {
    const entry=loaded.registry.cases.find(c=>c.id===id)!,environment=envs.environments[id]?.path;
    if(!environment || (await loadEnvironment(environment)).hash!==envs.environments[id].sha256) throw new Error('Invalid per-case environment');
    for(const mode of ['enabled','disabled'] as const) {
      const selection={cases:[entry.family==='navigation'?'navigation' as const:'correction' as const],adapters:mode==='disabled'?['local' as const]:[...ADAPTERS],profile:'native' as const,subagents:mode,portfolio:{registry:resolve(registryPath),caseId:id}};
      const gate=await offlinePreflight(environment,join(proofs,id),join(gates,id+'-'+mode),signal,selection);
      if(!gate.ready) throw new Error(`Offline gate failed: ${id}/${mode}`);
    }
  }
  for(const item of balancedPlan(activeIds)) {
    const entry=loaded.registry.cases.find(c=>c.id===item.caseId)!;
    const row={...item,family:entry.family,environment:envs.environments[item.caseId].path,gate:join(resolve(gates),item.caseId+'-'+(item.armId==='local-solo'?'disabled':'enabled'),'gate.json'),configurationSha256:''};
    row.configurationSha256=(await campaignIdentity(configuration(plan,row))).configurationSha256;plan.entries.push(row);
  }
  await writeFile(output,JSON.stringify(plan,null,2)+'\n',{flag:'wx',mode:0o600});return plan;
}
export async function assertPortfolioPlan(plan:PortfolioPlan) {
  const loaded=await loadRegistry(plan.registry);selectActive(loaded.registry,plan.activeIds);
  if(plan.schemaVersion!==1 || plan.kind!=='code-portfolio-exploration-v1' || plan.ledgerRoot!==PORTFOLIO_LEDGER_ROOT || plan.registrySha256!==loaded.sha256
    || plan.runs!==1 || plan.model!=='deepseek-v4.1-flash' || plan.profile!=='native' || plan.compaction!=='on' || plan.watchdogMs!==PORTFOLIO_WATCHDOG_MS
    || plan.benchmarkSourcesSha256!==(await benchmarkSources()).sha256 || JSON.stringify(plan.prices)!==JSON.stringify(PUBLIC_PRICES)
    || JSON.stringify(plan.reserveIds)!==JSON.stringify(loaded.registry.cases.filter(c=>c.partition==='reserve').map(c=>c.id))
    || plan.activeIds.some(id=>loaded.registry.cases.find(c=>c.id===id)?.partition!=='active')
    || JSON.stringify(plan.entries.map(({order,caseId,armId,adapter})=>({order,caseId,armId,adapter})))!==JSON.stringify(balancedPlan(plan.activeIds).map(({order,caseId,armId,adapter})=>({order,caseId,armId,adapter})))) throw new Error('Frozen 30-trial plan mismatch');
  for(const id of plan.activeIds) {
    const normal=plan.entries.find(e=>e.caseId===id && e.armId==='local-normal'),solo=plan.entries.find(e=>e.caseId===id && e.armId==='local-solo');
    if(!normal || !solo || normal.environment!==solo.environment) throw new Error('Local normal/solo must share the exact final environment');
  }
  for(const entry of plan.entries) {
    if(entry.mode!==ARMS[entry.armId].mode || entry.subagents!==ARMS[entry.armId].subagents) throw new Error('Arm capability metadata mismatch');
    if(entry.family!==loaded.registry.cases.find(c=>c.id===entry.caseId)?.family) throw new Error('Case family changed');
    const options=configuration(plan,entry);
    if((await campaignIdentity(options)).configurationSha256!==entry.configurationSha256) throw new Error('Plan configuration drift');
    await assertGate(entry.gate,entry.environment,{cases:options.cases!,adapters:[entry.adapter],profile:'native',subagents:options.subagents,portfolio:options.portfolio});
  }
  return loaded;
}
export async function portfolioOracle(registryPath:string,environmentsPath:string,output:string,signal?:AbortSignal) {
  const loaded=await loadRegistry(registryPath),envs=JSON.parse(await readFile(environmentsPath,'utf8'));
  if(envs.registrySha256!==loaded.sha256) throw new Error('Oracle environment registry mismatch');
  await mkdir(output,{mode:0o700,recursive:true});
  for(const entry of selectActive(loaded.registry,loaded.registry.cases.filter(c=>c.partition==='active').map(c=>c.id))) {
    signal?.throwIfAborted();
    const selected=await campaignCases({portfolio:{registry:registryPath,caseId:entry.id}}),folder=join(output,entry.id);await mkdir(folder,{mode:0o700,recursive:true});
    if(selected.selected?.kind==='navigation') {
      const nav=selected.navigation;
      const answers={empty:'',oracle:'```python\n'+JSON.parse(nav.gold).function.trimEnd()+'\n```',wrong:'```python\ndef incorrect_control():\n    return None\n```'};
      const proofs=await Promise.all(Object.entries(answers).map(async([name,answer])=>({name,grade:await gradeNavigation(answer,nav.gold,signal)})));
      await writeFile(join(folder,'navigation-controls.json'),JSON.stringify({manifestSha256:nav.manifestSha256,proofs},null,2)+'\n');
      if(proofs.some(p=>p.grade.status!==({empty:'invalid_format',oracle:'correct',wrong:'incorrect'} as Record<string,string>)[p.name])) throw new Error('Navigation scorer controls failed');
    } else if(selected.selected?.kind==='correction') {
      const c=selected.selected,custom=entry.kind==='custom-integration-v1';
      const oracle=await readFile(join(c.correction.root,custom?'oracle.patch':'solution/gold_patch.diff'),'utf8');
      for(const [name,patch] of [['empty',''],['oracle',oracle]]) {
        const proofPath=join(folder,name!);let grade;
        try {
          grade=JSON.parse(await readFile(join(proofPath,'grade.json'),'utf8'));
          if(grade.patchSha256!==sha256(patch!) || grade.manifestSha256!==c.correction.manifestSha256) throw new Error('Existing oracle proof identity mismatch');
          for(const [file,hash] of Object.entries(grade.artifacts as Record<string,string>)) if(sha256(await readFile(join(proofPath,file)))!==hash) throw new Error('Existing oracle proof artifact mismatch');
        } catch(error) {
          if((error as NodeJS.ErrnoException).code!=='ENOENT') throw error;
          grade=await c.grade(patch!,proofPath,signal,envs.environments[entry.id].image);
        }
        if(grade.status!==(name==='empty'?'unresolved':'resolved')) throw new Error(`Offline ${name} control failed: ${entry.id}: ${grade.error??grade.status}`);
      }
      if(custom) {
        // Syntactically valid but obviously wrong change must fail independently of an empty patch.
        const file=entry.language==='python'?'fieldlog/report.py':'src/rates.mjs';
        const wrong=entry.language==='python'?'def summarize(observations):\n    return []\n':'export function quote() { return 0; }\n';
        const base=await readFile(join(c.correction.root,'candidate',file),'utf8');
        const lines=base.trimEnd().split('\n'),replacement=wrong.trimEnd().split('\n');
        const patch=`diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,${lines.length} +1,${replacement.length} @@\n${lines.map(l=>'-'+l).join('\n')}\n${replacement.map(l=>'+'+l).join('\n')}\n`;
        const grade=await c.grade(patch,join(folder,'wrong'),signal,envs.environments[entry.id].image);
        if(grade.status!=='unresolved') throw new Error('Obvious-error custom control failed');
      }
    }
  }
}
export interface PortfolioResult {schemaVersion:1;kind:'code-portfolio-exploration-v1';planSha256:string;plan:PortfolioPlan;status:'running'|'complete'|'stopped';stoppedReason:string|null;claimedOrders:number[];campaigns:{order:number;path:string;data:CodeCampaign}[];}
export async function claimPortfolioCampaign(planPath:string,output:string,planSha256:string,ledgerRoot=PORTFOLIO_LEDGER_ROOT) {
  const ledger=resolve(ledgerRoot);await mkdir(ledger,{recursive:true,mode:0o700});
  await writeFile(join(ledger,'campaign.claim.json'),JSON.stringify({planSha256,planPath:resolve(planPath),output,startedAt:new Date().toISOString()}),{flag:'wx',mode:0o600});
  return ledger;
}
export interface ContinuationDiagnostic {
  planSha256:string;previousResultsSha256:string;sharedFailureExcluded:true;independentOrders:number[];reason:string;
  evidence:{path:string;sha256:string}[];
}
export function validateContinuation(plan:PortfolioPlan,previous:PortfolioResult,diagnostic:ContinuationDiagnostic,planSha256:string,previousHash:string) {
  const orders=diagnostic.independentOrders;
  if(previous.status!=='stopped' || previous.planSha256!==planSha256 || diagnostic.planSha256!==planSha256
    || diagnostic.previousResultsSha256!==previousHash || diagnostic.sharedFailureExcluded!==true || !diagnostic.reason?.trim()
    || !diagnostic.evidence?.length || !orders?.length || new Set(orders).size!==orders.length
    || orders.some(order=>!plan.entries.some(e=>e.order===order) || previous.claimedOrders.includes(order)))
    throw new Error('Continuation requires a bound offline diagnosis and only never-claimed independent combinations');
  return plan.entries.filter(e=>orders.includes(e.order));
}
export async function runPortfolio(planPath:string,output:string,source:NodeJS.ProcessEnv,signal?:AbortSignal,progress:(s:string)=>void=()=>{},continuationPath?:string) {
  const raw=await readFile(planPath,'utf8'),plan:PortfolioPlan=JSON.parse(raw);await assertPortfolioPlan(plan);
  output=resolve(output);
  let ledger:string,result:PortfolioResult,entries=plan.entries;
  if(continuationPath) {
    const previousRaw=await readFile(join(output,'results.json'),'utf8'),previous:PortfolioResult=JSON.parse(previousRaw);
    const diagnosticRaw=await readFile(continuationPath,'utf8'),diagnostic:ContinuationDiagnostic=JSON.parse(diagnosticRaw);
    entries=validateContinuation(plan,previous,diagnostic,sha256(raw),sha256(previousRaw));
    if(JSON.stringify(previous.plan)!==JSON.stringify(plan)) throw new Error('Continuation cannot alter the frozen plan');
    const proofs=await freezeInputs(output,diagnostic.evidence.map(e=>e.path));
    for(const evidence of diagnostic.evidence) if(proofs.find(p=>p.path===evidence.path)?.sha256!==evidence.sha256) throw new Error('Offline diagnostic evidence hash/path mismatch');
    ledger=PORTFOLIO_LEDGER_ROOT;
    const claim=JSON.parse(await readFile(join(ledger,'campaign.claim.json'),'utf8'));
    if(claim.planSha256!==sha256(raw) || claim.output!==output) throw new Error('Continuation ledger mismatch');
    // One continuation from this exact stopped state; never reclaim an attempted combination.
    await writeFile(join(ledger,`continuation-${sha256(previousRaw)}.json`),diagnosticRaw,{flag:'wx',mode:0o600});
    await writeFile(join(output,`stopped-results-${sha256(previousRaw)}.json`),previousRaw,{flag:'wx',mode:0o600});
    result={...previous,status:'running',stoppedReason:null};
  } else {
    await mkdir(output,{mode:0o700});
    ledger=await claimPortfolioCampaign(planPath,output,sha256(raw));
    result={schemaVersion:1,kind:'code-portfolio-exploration-v1',planSha256:sha256(raw),plan,status:'running',stoppedReason:null,claimedOrders:[],campaigns:[]};
  }
  const save=async()=>{await writeFile(join(output,'results.json'),JSON.stringify({...result,normalized:portfolioRows(result)},null,2)+'\n',{mode:0o600});await writeFile(join(output,'report.md'),portfolioReport(result),{mode:0o600});};
  if(!continuationPath) await cp(planPath,join(output,'plan.json'));await save();
  try {
    for(const entry of entries) {
      if(signal?.aborted) throw new Error('Campaign interrupted before next candidate');
      await assertPortfolioPlan(plan);
      const config=configuration(plan,entry);
      await writeFile(join(ledger,`${String(entry.order).padStart(2,'0')}-${entry.caseId}-${entry.armId}.json`),JSON.stringify({entry,claimedAt:new Date().toISOString(),planSha256:sha256(raw)}),{flag:'wx',mode:0o600});
      result.claimedOrders.push(entry.order);await save();
      const folder=join(output,`${String(entry.order).padStart(2,'0')}-${entry.caseId}-${entry.armId}`);
      let data:CodeCampaign;
      try { data=await runCodeCampaign({...config,output:folder,runs:1,signal},source,progress); }
      catch(error) {
        try { const partial:CodeCampaign=JSON.parse(await readFile(join(folder,'results.json'),'utf8'));result.campaigns.push({order:entry.order,path:relative(output,folder),data:partial});await save(); } catch { /* The permanent claim still records an incomplete attempted combination. */ }
        throw error;
      }
      result.campaigns.push({order:entry.order,path:relative(output,folder),data});await save();
      if(entry.armId==='local-solo') await assertSoloTrace(data,folder);
      const trial=data.trials[0];
      if(data.trials.length!==1 || !trial || trial.execution.status!=='ok' || trial.captureError || !trial.grade || trial.grade.status==='error') throw new Error(`Technical failure at ${entry.caseId}/${entry.armId}; no paid retry`);
    }
    result.status=result.claimedOrders.length===30?'complete':'stopped';
    if(result.status==='stopped') result.stoppedReason='Independent continuation finished; other unattempted combinations remain held';
  } catch(error) {result.status='stopped';result.stoppedReason=error instanceof Error?error.message:'Campaign failure';}
  finally {await save();}
  return result;
}
export function portfolioRows(result:PortfolioResult) {
  return result.plan.entries.map(entry=>{
    const campaign=result.campaigns.find(c=>c.order===entry.order),trial=campaign?.data.trials[0],metrics=trial?.execution.metrics;
    return {...entry,status:trial?.execution.status??(result.claimedOrders.includes(entry.order)?'claimed-incomplete':'not-attempted'),quality:trial?.grade?.status??'unscored',score:trial?.grade&&trial.grade.status!=='error'?Number(['resolved','correct'].includes(trial.grade.status)):null,
      agentMs:trial?.execution.durationMs??null,overheadMs:trial?.overheadMs??null,graderMs:trial?.graderDurationMs??null,
      metrics:metrics??null,cost:metrics?normalizedCost(metrics.tokens):null,publicCostScope:metrics?.coverage??'unknown',publicCostIsLowerBound:entry.adapter!=='local'||metrics?.usageComplete!==true,partialCostLowerBound:metrics?.partialTokens?normalizedCost(metrics.partialTokens):null,
      catalogueCost:metrics?.cost??null,trace:trial?.execution.trace??null,campaign:campaign?.path??null};
  });
}
export function portfolioReport(result:PortfolioResult) {
  const rows=portfolioRows(result),s=(v:number|null|undefined,d=2)=>v==null?'?':v.toFixed(d);
  const text=['# Première exploration diversifiée — quatre harness, cinq bras', '', `État : ${result.status}. ${result.claimedOrders.length}/30 combinaisons commencées ; ${result.campaigns.length} dossiers de résultats. Réserves : 0 candidat autorisé sur 4.`,result.stoppedReason??'',
    '', 'Modèle demandé : DeepSeek V4.1 Flash via Go ; effort max ; local native et compaction standard on, modes enabled/disabled sur mêmes sources/images finales. Un seul passage, watchdog externe de 900 s, aucun préflight candidat supplémentaire.',
    '', '| Cas | Client | Exécution | Qualité | Agent s | Setup s | Capture s | Grader s | Frais | Cache | Sortie+raisonnement | USD off-peak |', '|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|'];
  for(const r of rows) text.push(`| ${r.caseId} | ${r.armId} | ${r.status} | ${r.quality} | ${s(r.agentMs===null?null:r.agentMs/1000)} | ${s(r.overheadMs?r.overheadMs.setup/1000:null)} | ${s(r.overheadMs?r.overheadMs.capture/1000:null)} | ${s(r.graderMs===null?null:r.graderMs/1000)} | ${r.cost?.fresh??'?'} | ${r.cost?.cache??'?'} | ${r.cost?.outputIncludingReasoning??'?'} | ${s(r.cost?.offPeakUsd,5)} |`);
  text.push('','## Agrégats sur cas communs','','| Client | Cas communs notés | Résolus | Agent total s | Coût total connu USD off-peak | Usages chiffrables (périmètre natif) | Coût par résolu USD |','|---|---:|---:|---:|---:|---:|---:|');
  const common=result.plan.activeIds.filter(id=>rows.filter(r=>r.caseId===id && r.score!==null).length===5);
  for(const armId of ARM_IDS) {
    const xs=rows.filter(r=>r.armId===armId && common.includes(r.caseId)),resolved=xs.filter(r=>r.score===1).length;
    const known=xs.filter(r=>r.cost?.offPeakUsd!=null),total=known.reduce((n,r)=>n+r.cost!.offPeakUsd!,0);
    text.push(`| ${armId} | ${xs.length} | ${resolved} | ${s(xs.reduce((n,r)=>n+(r.agentMs??0),0)/1000)} | ${s(total,5)} | ${known.length}/${xs.length} | ${known.length===xs.length&&resolved?s(total/resolved,5):'?'} |`);
  }
  text.push('','## Toutes les tentatives, échecs inclus','','| Client | Tentées / prévues | Résolues | Coût connu USD off-peak | Peak | Usages chiffrables | Coût par résolu |','|---|---:|---:|---:|---:|---:|---:|');
  for(const armId of ARM_IDS) {
    const xs=rows.filter(r=>r.armId===armId && r.status!=='not-attempted'),resolved=xs.filter(r=>r.score===1).length;
    const known=xs.filter(r=>r.cost?.offPeakUsd!=null),total=known.reduce((n,r)=>n+r.cost!.offPeakUsd!,0);
    text.push(`| ${armId} | ${xs.length}/6 | ${resolved} | ${s(total,5)} | ${s(total*2,5)} | ${known.length}/${xs.length} | ${known.length===xs.length&&resolved?s(total/resolved,5):'?'} |`);
  }
  text.push('','## Familles','','| Famille | Cas communs | '+ARM_IDS.join(' | ')+' |','|---|---:|---:|---:|---:|---:|---:|');
  for(const family of ['navigation','regression','transverse','contract','integration']) {
    const ids=common.filter(id=>result.plan.entries.find(e=>e.caseId===id)?.family===family);
    text.push(`| ${family} | ${ids.length} | ${ARM_IDS.map(a=>rows.filter(r=>r.armId===a&&ids.includes(r.caseId)&&r.score===1).length).join(' | ')} |`);
  }
  text.push('','## Ablation de capacité locale, par cas','','| Cas | Mode | Qualité | Agent s | Appels modèle | Frais | Cache | Sortie+raisonnement | USD off-peak |','|---|---|---|---:|---:|---:|---:|---:|---:|');
  for(const id of result.plan.activeIds) for(const armId of ['local-normal','local-solo'] as const) {
    const r=rows.find(x=>x.caseId===id&&x.armId===armId)!;
    text.push(`| ${id} | ${armId} | ${r.quality} | ${s(r.agentMs===null?null:r.agentMs/1000)} | ${r.metrics?.modelCalls??'?'} | ${r.cost?.fresh??'?'} | ${r.cost?.cache??'?'} | ${r.cost?.outputIncludingReasoning??'?'} | ${s(r.cost?.offPeakUsd,5)} |`);
  }
  text.push('','Six cas exploratoires, aucun score public officiel ni classement universel. Navigation : AST adapté ; intégrations : projets custom. Cas publics potentiellement présents dans les données d’entraînement. Les tâches et le runtime diffèrent des historiques Ansible/Black : aucune causalité REPL isolée.',
    '',`Tarif commun : [DeepSeek](${PUBLIC_PRICES.source}), vérifié le ${PUBLIC_PRICES.verifiedAt} : par million USD frais 0.15 / cache 0.003 / sortie 0.60 ; peak ×2. Formule par essai, puis somme de tous les essais, y compris échecs. Cache inclus dans l’entrée totale est soustrait pour les frais ; sortie normalisée inclut le raisonnement connu. Scénarios théoriques, coûts catalogue natifs et facture Go distincts ; facture réelle inconnue.`,
    '', 'Les agrégats communs se limitent aux cas notés chez les cinq bras ; le tableau de toutes les tentatives inclut aussi les échecs et incomplets. Les coûts externes portent sur leur périmètre observé et restent des bornes basses si des enfants sont hors couverture. Le JSON conserve toutes les tentatives et les coûts connus hors de cette intersection ; toute donnée manquante reste inconnue, tout coût partiel reste une borne basse. Avec un passage, les coûts par cas sont des observations uniques, sans médiane de trois essais.',
    '', 'LocalTrace et transcripts/exports disponibles donnent une visibilité différente selon le client. Les appels, outils, agents et tokens absents ne sont pas imputés à zéro. Les remises déclarées et contre-vérifications ciblées restent des diagnostics ; une absence spontanée de délégation en mode normal est un résultat valide. Solo est un contrôle de capacité, avec refus hôte vérifié offline ; le modèle live ne doit pas être forcé à demander un enfant.','');
  return text.join('\n');
}

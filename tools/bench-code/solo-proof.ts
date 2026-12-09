import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CodeCampaign } from './campaign.ts';

/** Inspect the already captured trial; no new model, replay or adversarial live request. */
export async function assertSoloTrace(data:CodeCampaign,folder:string) {
  const trial=data.trials[0];
  if(data.armId!=='local-solo' || data.subagents!=='disabled' || !trial || trial.execution.adapter!=='local' || trial.execution.metrics.agents!==1 || trial.execution.trace?.status!=='complete') throw new Error('Solo trial capability/trace metadata incomplete');
  const events=(await readFile(join(folder,trial.execution.artifacts.events),'utf8')).split('\n').filter(Boolean).map(s=>JSON.parse(s));
  const trace=(await readFile(join(folder,trial.execution.artifacts.localTrace!),'utf8')).split('\n').filter(Boolean).map(s=>JSON.parse(s));
  const created=trace.filter(r=>r.type==='agent_created');
  const calls=trace.filter(r=>r.type==='model_input' && r.data?.purpose==='agent');
  const policyEvents=events.filter(r=>r.type==='benchmark_capabilities');
  const systemTexts=calls.map(r=>(r.data?.context?.messages??[]).filter((m:{role?:string})=>['system','developer'].includes(m.role??'')).map((m:{content?:unknown})=>typeof m.content==='string'?m.content:JSON.stringify(m.content)).join('\n'));
  const promptHasDelegation=systemTexts.some(s=>/délég|worker|leaf|enfants|task\.(run|spawn|wait|collect)|rlm\./i.test(s));
  const proof={schemaVersion:1,armId:data.armId,subagents:data.subagents,capabilityEvent:policyEvents.length===1 && policyEvents[0].subagents==='disabled',
    agentCreations:created.length,onlyMainCreated:created.length===1 && created[0].data.agentId==='main' && created[0].data.subagents==='disabled',
    childModelRequests:calls.filter(r=>r.data.agentId!=='main').length,promptHasDelegation,systemContextsChecked:systemTexts.length,
    internalAdmissionEvidence:'Frozen product policy refuses child operations before admission/runtime/model; owner offline tests retained. Complete local trace observes one agent and no child model context.',
    traceComplete:true,modelCallsByProof:0};
  await writeFile(join(folder,'solo-capability-proof.json'),JSON.stringify(proof,null,2)+'\n',{mode:0o600});
  if(!proof.capabilityEvent || !proof.onlyMainCreated || proof.childModelRequests!==0 || proof.promptHasDelegation || !proof.systemContextsChecked) throw new Error('Solo capability proof failed; stop before another paid trial');
  return proof;
}

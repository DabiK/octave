import { parseArgs } from 'node:util';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { reserveProofs } from './portfolio-reserve-proofs.ts';
import { buildPortfolioEnvironment } from './portfolio-environment.ts';
import { makePortfolioPlan, portfolioOracle, runPortfolio, portfolioReport, portfolioRows } from './portfolio.ts';
import type { PortfolioResult } from './portfolio.ts';
import { scoreCampaign } from './score.ts';
const {values,positionals}=parseArgs({allowPositionals:true,options:{registry:{type:'string'},template:{type:'string'},environments:{type:'string'},proofs:{type:'string'},gates:{type:'string'},plan:{type:'string'},output:{type:'string'},campaign:{type:'string'},diagnostic:{type:'string'},help:{type:'boolean',short:'h'}}});
const controller=new AbortController();process.on('SIGINT',()=>{controller.abort();process.exitCode=130;});process.on('SIGTERM',()=>{controller.abort();process.exitCode=143;});
const need=(name:keyof typeof values)=>{const v=values[name];if(typeof v!=='string') throw new Error(`--${name} required`);return resolve(v);};
try {
 if(values.help || !positionals.length) console.log(`Code portfolio: one exploration, six active/four reserved, five arms including local normal/solo. Only run invokes models.\nprepare --registry FILE --template RELEASED_ENV --output NEW_FOLDER\noracle --registry FILE --environments FILE --output NEW_FOLDER\nreserve-proofs --registry FILE --output NEW_FOLDER (offline controls only, no candidate)\nplan --registry FILE --environments FILE --proofs FOLDER --gates NEW_FOLDER --output NEW_PLAN_FILE\nrun --plan FILE --output NEW_FOLDER [--diagnostic BOUND_OFFLINE_DIAGNOSIS for never-claimed independent continuation] (exactly 30 one-run entries maximum, no retries/preflight extra)\nscore --registry FILE --campaign FOLDER --output NEW_FOLDER (offline replay only)`);
 else if(positionals.length!==1) throw new Error('Exactly one command expected');
 else switch(positionals[0]) {
  case 'prepare': await buildPortfolioEnvironment(need('registry'),need('template'),need('output'),controller.signal);break;
  case 'reserve-proofs': await reserveProofs(need('registry'),need('output'),controller.signal);break;
  case 'oracle': await portfolioOracle(need('registry'),need('environments'),need('output'),controller.signal);break;
  case 'plan': await makePortfolioPlan(need('registry'),need('environments'),need('proofs'),need('gates'),need('output'),controller.signal);break;
  case 'run': {const result=await runPortfolio(need('plan'),need('output'),process.env,controller.signal,console.log,typeof values.diagnostic==='string'?resolve(values.diagnostic):undefined);if(result.status!=='complete') process.exitCode||=1;break;}
  case 'score': {
    const campaign=need('campaign'),output=need('output'),registry=need('registry');
    const data:PortfolioResult=JSON.parse(await readFile(join(campaign,'results.json'),'utf8'));
    if(data.kind!=='code-portfolio-exploration-v1') throw new Error('Not a portfolio campaign');
    await mkdir(output,{mode:0o700});
    for(const row of data.campaigns) {
      const entry=data.plan.entries.find(e=>e.order===row.order);if(!entry) throw new Error('Unknown saved trial');
      const evaluation=await scoreCampaign(join(campaign,row.path),join(output,`grade-${row.order}`),controller.signal,{registry,caseId:entry.caseId});row.data=evaluation;
    }
    await writeFile(join(output,'evaluation.json'),JSON.stringify({...data,normalized:portfolioRows(data),modelCallsByGrader:0,tokensByGrader:0},null,2)+'\n');
    await writeFile(join(output,'report.md'),portfolioReport(data));
    if(data.campaigns.some(c=>c.data.trials.some(t=>t.grade?.status==='error'))) process.exitCode||=1;
    break;
  }
  default:throw new Error('Unknown portfolio command');
 }
} catch(error) {console.error(error instanceof Error?error.message:'Portfolio command failed');process.exitCode||=1;}

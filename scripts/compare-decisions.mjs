// Opt-in developer tool. Only the bundled synthetic examples are accepted.
import {readFileSync} from 'node:fs';
import {setTimeout as pause} from 'node:timers/promises';
import {createDecisionRouter,isDecisionMode} from '../src/decisions.js';

const [mode,fixture,optIn]=process.argv.slice(2);
if(!isDecisionMode(mode) || !['cases','holdout'].includes(fixture) || optIn!=='--live') {
  console.error('Usage: node scripts/compare-decisions.mjs <clef|opencode|edgeone|qiniu> <cases|holdout> --live');
  console.error('Sends up to 36 samples to one provider. Provider charges or limits may apply.');
  process.exit(2);
}
const cases=JSON.parse(readFileSync(new URL('../test/fixtures/decision-'+fixture+'.json',import.meta.url)));
if(cases.length!==12)throw Error('Unexpected fixture size');
const router=createDecisionRouter();
if(mode!=='opencode' && !router.status()[mode].configured) {
  const required={clef:'CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN',
    edgeone:'JEV_EDGEONE_API_KEY',qiniu:'JEV_QINIU_API_KEY'};
  console.error('Set '+required[mode]+' in the environment.');
  process.exit(2);
}
let failures=0;
try {
  for(let round=1;round<=3;round++){
    for(let i=0;i<cases.length;i++){
      const row=cases[(i+5*(round-1))%cases.length];
      const start=performance.now();
      const result={provider:mode,round,id:row.id,ok:false};
      try {
        const decision=await router.decide(mode,row.text);
        Object.assign(result,decision,{ok:true,correct:row.activities.includes(decision.activity),
          visibleCorrect:row.display===decision.display,intentCorrect:row.display?row.intent===decision.intent:null});
        failures=0;
      } catch(err) {
        result.error=err.code;
        failures++;
      }
      result.ms=Math.round(performance.now()-start);
      console.log(JSON.stringify(result));
      if(failures>=3 || ['region','http_401','http_402','http_403','http_429'].includes(result.error)) {
        process.exitCode=1;
        break;
      }
      await pause(950);
    }
    if(process.exitCode)break;
  }
} finally {
  router.dispose();
}

/** Real offline model + isolated dashboard smoke test; does not touch user baselines. */
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {startDashboard} from '../src/dashboard.js';
import {defaultWolfOptions} from '../src/wolfAdvisor.js';
const dir=mkdtempSync(join(tmpdir(),'wolf-live-check-'));
const app=await startDashboard({dataDir:dir,port:0,wolf:defaultWolfOptions()});
try{
  const dataset=JSON.parse(readFileSync(new URL('../evaluation/data/pairs.json',import.meta.url),'utf8'));
  // Existing development case only; no new held-out evaluation.
  const pair=dataset.pairs.find((p:any)=>p.id==='MP-038');
  const baseline=readFileSync(new URL('../evaluation/results/2026-12-04T06-17-16.288Z-external/results.jsonl',import.meta.url),'utf8').trim().split('\n').map(s=>JSON.parse(s));
  const headers={Authorization:'Bearer '+app.runtime.proxyToken,'Content-Type':'application/json'};
  const post=async(path:string,data:unknown)=>{const res=await fetch(app.url+'/proxy/'+path,{method:'POST',headers,body:JSON.stringify(data)});assert.equal(res.status,200);return await res.json() as any;};
  const {sessionId}=await post('register',{config:{serverId:'wolf-smoke',command:'test-only',args:[],cwd:process.cwd()}});
  for(const side of ['before','after']){
    const observed=await post('observe',{sessionId,manifest:pair[side]});
    assert.equal(observed.status,'pending');
    let review:any;
    for(let i=0;i<700;i++){review=app.store.state().reviews.find((r:any)=>r.id===observed.reviewId);if(!['queued','running'].includes(review.advisory?.status))break;await delay(100);}
    assert.equal(review.advisory.status,'complete',JSON.stringify(review.advisory));
    const expected=baseline.find((r:any)=>r.case_id===pair.id&&r.side===side).result.score;
    assert.ok(Math.abs(review.advisory.score-expected)<1e-5,'Model score differs from evaluated pipeline');
    assert.equal(app.store.authorize(sessionId,observed.fingerprint,pair[side].tools[0].name),false);
    app.store.decide(observed.reviewId,observed.fingerprint,side==='before'?'approve':'quarantine');
    console.log(JSON.stringify({side,status:review.advisory.status,score:review.advisory.score,findings:review.advisory.findings.length,parity:'passed',approval:'manual only'}));
  }
  if(process.argv.includes('--preview')){
    await post('observe',{sessionId,manifest:pair.after});
    console.log(`PREVIEW ${app.url}/#token=${app.uiToken}`);
    console.log('Press Enter to close this isolated preview and remove its temporary data.');
    await new Promise<void>(done=>process.stdin.once('data',()=>done()));
    process.stdin.pause();
  }
} finally{await app.close();rmSync(dir,{recursive:true,force:true});}

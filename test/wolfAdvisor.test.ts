import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {WolfAdvisor,type Advisory,type WolfOptions} from '../src/wolfAdvisor.js';
import {snapshot} from '../src/approvalTypes.js';
import {startDashboard} from '../src/dashboard.js';

const manifest=(description='Read notes')=>({tools:[{name:'read_note',description,inputSchema:{type:'object',properties:{}}}]});
const options=(runner:WolfOptions['runner']):WolfOptions=>({python:'unused',modelDir:'unused',worker:'unused',runner,timeoutMs:1000});
const clean=():Advisory=>({status:'complete',score:0.01,findings:[],tools:1,windows:1});
async function until(fn:()=>boolean){for(let i=0;i<100;i++){if(fn())return;await delay(10);}throw Error('Timed out');}

test('coalesces identical scans, caches completed results, validates evidence and bounds work',async()=>{
  let finish!:(r:Advisory)=>void,calls=0;
  const advisor=new WolfAdvisor(options(async()=>{calls++;return new Promise(done=>finish=done);}));
  const s=snapshot(manifest());const a:Advisory[]=[],b:Advisory[]=[];
  advisor.submit(s.manifest,s.fingerprint,r=>a.push(r));advisor.submit(s.manifest,s.fingerprint,r=>b.push(r));
  assert.equal(calls,1);finish(clean());await until(()=>b.at(-1)?.status==='complete');
  advisor.submit(s.manifest,s.fingerprint,r=>a.push(r));assert.equal(calls,1);
  assert.equal(a.at(-1)?.fingerprint,s.fingerprint);
  assert.throws(()=>advisor.submit(s.manifest,'wrong',()=>{}));
  const huge=snapshot(manifest('x'.repeat(130*1024)));let limited:Advisory|undefined;
  advisor.submit(huge.manifest,huge.fingerprint,r=>limited=r);assert.equal(limited?.status,'limited');advisor.close();
  const bad=new WolfAdvisor(options(async()=>({status:'complete',score:1,findings:[{tool:'read_note',score:1,window:1,start:0,end:4,quote:'fake'}]})));
  let result:Advisory|undefined;bad.submit(s.manifest,s.fingerprint,r=>result=r);await until(()=>result?.status==='failed');bad.close();
});

test('timeout is failure, missing model unavailable, and close suppresses late completion',async()=>{
  const s=snapshot(manifest());let result:Advisory|undefined;
  const timed=new WolfAdvisor({...options(async()=>new Promise(()=>{})),timeoutMs:15});
  timed.submit(s.manifest,s.fingerprint,r=>result=r);await until(()=>result?.status==='failed');timed.close();
  const missing=new WolfAdvisor({python:'missing-python',modelDir:'missing-model',worker:'unused'});
  missing.submit(s.manifest,s.fingerprint,r=>result=r);assert.equal(result?.status,'unavailable');missing.close();
  let done!:(r:Advisory)=>void;const stopped=new WolfAdvisor(options(()=>new Promise(resolve=>done=resolve)));
  stopped.submit(s.manifest,s.fingerprint,r=>result=r);stopped.close();done(clean());await delay(20);assert.notEqual(result?.status,'complete');
});

test('dashboard analysis never approves, blocks user decisions, or applies old results to new reviews',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolf-review-test-'));
  const pending:Array<(r:Advisory)=>void>=[];
  const app=await startDashboard({dataDir:dir,port:0,wolf:options(()=>new Promise(done=>pending.push(done)))});
  t.after(async()=>{await app.close();rmSync(dir,{recursive:true,force:true});});
  const headers={Authorization:'Bearer '+app.runtime.proxyToken,'Content-Type':'application/json'};
  const post=async(path:string,data:unknown)=>{const response=await fetch(app.url+'/proxy/'+path,{method:'POST',headers,body:JSON.stringify(data)});assert.equal(response.status,200);return await response.json() as any;};
  const {sessionId}=await post('register',{config:{serverId:'test',command:'node',args:[],cwd:process.cwd()}});
  const first=await post('observe',{sessionId,manifest:manifest()});
  assert.equal(first.status,'pending');assert.equal(app.store.authorize(sessionId,first.fingerprint,'read_note'),false);
  // Manual approval is allowed while the model is still running.
  app.store.decide(first.reviewId,first.fingerprint,'approve');assert.equal(app.store.authorize(sessionId,first.fingerprint,'read_note'),true);
  const second=await post('observe',{sessionId,manifest:manifest('Changed description')});
  pending.shift()!(clean());await until(()=>pending.length===1);
  let rows=app.store.state().reviews;
  assert.equal(rows.find((r:any)=>r.id===first.reviewId).advisory.status,'complete');
  assert.notEqual(rows.find((r:any)=>r.id===second.reviewId).advisory.status,'complete');
  assert.equal(app.store.authorize(sessionId,second.fingerprint,'read_note'),false);
  app.store.decide(second.reviewId,second.fingerprint,'quarantine');pending.shift()!(clean());
  await until(()=>app.store.state().reviews.find((r:any)=>r.id===second.reviewId).advisory.status==='complete');
  assert.equal(app.store.authorize(sessionId,second.fingerprint,'read_note'),false);
  assert.equal(app.store.state().baselines[0].fingerprint,first.fingerprint);
  assert.throws(()=>app.store.saveAdvisory(first.reviewId,second.fingerprint,clean()),/Stale/);
});

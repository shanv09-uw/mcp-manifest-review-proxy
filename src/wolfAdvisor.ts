import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RawManifest } from './types.js';
import { snapshot } from './approvalTypes.js';

export interface Advisory { status: 'queued'|'running'|'complete'|'failed'|'limited'|'unavailable'; message?: string; score?: number; findings?: Array<{tool: string;score:number;window:number;quote:string;start:number;end:number}>; [key:string]: unknown }
export interface WolfOptions { python: string; modelDir: string; worker: string; timeoutMs?: number; runner?: (manifest:RawManifest, signal:AbortSignal)=>Promise<Advisory> }
export function defaultWolfOptions(): WolfOptions {
  const root=fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'../':'../../',import.meta.url));
  return {python:process.env.MCP_GUARD_WOLF_PYTHON??resolve(root,'evaluation/.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python'),modelDir:process.env.MCP_GUARD_WOLF_MODEL_DIR??resolve(root,'evaluation/.models/wolf'),worker:resolve(root,'python/wolf_advisory.py')};
}
function execute(options:WolfOptions, manifest:RawManifest, signal:AbortSignal):Promise<Advisory> {
  return new Promise(resolveResult=>{
    const child=spawn(options.python,['-X','utf8',options.worker,options.modelDir],{stdio:['pipe','pipe','pipe'],windowsHide:true,shell:false});
    let output='',done=false;
    const finish=(r:Advisory)=>{if(done)return;done=true;signal.removeEventListener('abort',abort);resolveResult(r);};
    const abort=()=>{child.kill();finish({status:'failed',message:'Wolf analysis timed out or the service stopped.'});};
    signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
    child.stdin.on('error',()=>{});child.stderr.resume();
    child.stdout.on('data',chunk=>{output+=chunk.toString('utf8');if(Buffer.byteLength(output)>2*1024*1024){child.kill();finish({status:'failed',message:'Wolf output exceeded its size limit.'});}});
    child.on('error',()=>finish({status:'unavailable',message:'Cannot start the local Wolf Python worker.'}));
    child.on('close',code=>{
      if(done)return;
      try {if(code!==0)throw Error();const r=JSON.parse(output);if(!['complete','limited','failed'].includes(r.status))throw Error();finish(r);}catch{finish({status:'failed',message:'Wolf returned an invalid result.'});}
    });
    child.stdin.end(JSON.stringify(manifest));
  });
}
function validate(result:Advisory,manifest:RawManifest):Advisory {
  if(result.status!=='complete')return result;
  if(typeof result.score!=='number'||!Number.isFinite(result.score)||result.score<0||result.score>1||!Array.isArray(result.findings))throw Error('Invalid score');
  const normalized=snapshot(manifest).manifest;
  for(const f of result.findings){
    const tool=normalized.tools.find(t=>t.name===f.tool);const text=JSON.stringify(tool);
    if(!tool||!Number.isFinite(f.score)||f.score<0.5||f.score>1||!Number.isInteger(f.start)||!Number.isInteger(f.end)||f.start<0||f.end<=f.start||text.slice(f.start,f.end)!==f.quote)throw Error('Invalid finding');
  }
  if((result.score>=0.5)!==(result.findings.length>0))throw Error('Inconsistent findings');
  return result;
}
/** Single bounded worker; in-memory cache never survives a model/service restart. */
export class WolfAdvisor {
  private queue:Array<{manifest:RawManifest;fingerprint:string;key:string;identity:string}>=[];
  private listeners=new Map<string,Array<(r:Advisory)=>void>>();
  private cache=new Map<string,Advisory>();
  private current?:AbortController;
  private stopped=false;
  constructor(private options:WolfOptions) {}
  private identity() {
    const files=[this.options.python,this.options.worker,...['model.safetensors','config.json','tokenizer.json','tokenizer_config.json','special_tokens_map.json'].map(f=>resolve(this.options.modelDir,f))];
    return createHash('sha256').update(JSON.stringify(['wolf-complete-tool-v1',...files.map(f=>{try{const s=statSync(f);return [f,s.size,s.mtimeMs,s.ctimeMs];}catch{return [f,'missing'];}})])).digest('hex');
  }
  submit(manifest:RawManifest,fingerprint:string,update:(r:Advisory)=>void) {
    if(this.stopped)return;
    const identity=this.identity(),key=fingerprint+':'+identity;
    const emit=(r:Advisory)=>update({...r,fingerprint,detectorIdentity:identity,updatedAt:new Date().toISOString(),profile:'wolf-complete-tool-v1; 2048/256; max; threshold 0.5'});
    if(snapshot(manifest).fingerprint!==fingerprint)throw Error('Advisory fingerprint mismatch');
    const cached=this.cache.get(key);if(cached){emit(cached);return;}
    if(!this.options.runner&&(!existsSync(this.options.python)||!existsSync(resolve(this.options.modelDir,'model.safetensors')))){emit({status:'unavailable',message:'Local Wolf model or Python environment is missing. Approval remains manual.'});return;}
    if(Buffer.byteLength(JSON.stringify(manifest))>128*1024||manifest.tools.length>100){emit({status:'limited',message:'Analysis is limited to 100 tools and 128 KiB per manifest. No complete verdict is available.'});return;}
    const pending=this.listeners.get(key);if(pending){if(pending.length>=100){emit({status:'limited',message:'Too many concurrent reviews for this manifest.'});return;}pending.push(emit);emit({status:'queued'});return;}
    if(this.queue.length>=8){emit({status:'limited',message:'Wolf analysis queue is full. No result is available.'});return;}
    this.listeners.set(key,[emit]);this.queue.push({manifest:structuredClone(manifest),fingerprint,key,identity});emit({status:'queued'});void this.pump();
  }
  private async pump() {
    if(this.current||this.stopped)return;
    const task=this.queue.shift();if(!task)return;
    const controller=new AbortController();this.current=controller;
    const notify=(r:Advisory)=>{for(const fn of this.listeners.get(task.key)??[])fn(r);};
    notify({status:'running'});
    let timer:ReturnType<typeof setTimeout>|undefined;
    try {
      const timeout=new Promise<Advisory>(done=>{timer=setTimeout(()=>{controller.abort();done({status:'failed',message:'Wolf analysis timed out.'});},this.options.timeoutMs??60000);});
      const result=validate(await Promise.race([(this.options.runner??((m,s)=>execute(this.options,m,s)))(task.manifest,controller.signal),timeout]),task.manifest);
      if(task.identity!==this.identity())throw Error('Model files changed during analysis');
      if(!this.stopped){if(result.status==='complete'){this.cache.set(task.key,result);if(this.cache.size>128)this.cache.delete(this.cache.keys().next().value!);}notify(result);}
    } catch {if(!this.stopped)notify({status:'failed',message:'Wolf analysis failed validation or execution.'});}
    finally {clearTimeout(timer);this.listeners.delete(task.key);this.current=undefined;if(!this.stopped)void this.pump();}
  }
  close(){this.stopped=true;this.current?.abort();this.queue=[];this.listeners.clear();this.cache.clear();}
}

import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {loadDataset,fingerprint,at,canonical} from './lib.mjs';
import {validate} from './validate.mjs';
import {invoke} from './worker.mjs';
const args=process.argv.slice(2);const get=(key,fallback)=>{const i=args.indexOf(key);if(i<0)return fallback;if(!args[i+1]||args[i+1].startsWith('--'))throw new Error(`Missing ${key}`);return args[i+1];};
const component=get('--component','structural'),split=get('--split','development');
if(!['development','held_out','all'].includes(split))throw new Error('Invalid split');
if(!['structural','contract-smoke','external'].includes(component))throw new Error('Unknown component');
const dataset=await loadDataset();validate(dataset);
const config=component==='external'?JSON.parse(await readFile(get('--config','adapter.json'),'utf8')):null;
if(config && (!config.command||!Array.isArray(config.args)||!['snapshot','pair'].includes(config.mode)||!config.version))throw new Error('Adapter requires command, args, mode, version');
const adapter=component==='external'?null:await import(`./adapters/${component}.mjs`);
const mode=config?.mode??(component==='structural'?'pair':'snapshot');
const rows=[];
const selected=dataset.pairs.filter(c=>split==='all'||c.split===split);
let batchResult, batchIndex=0;
if(config?.batch){
  const jobs=selected.flatMap(c=>mode==='pair'?[{protocol_version:1,before:c.before,after:c.after}]:['before','after'].map(s=>({protocol_version:1,snapshot:c[s]})));
  console.log(`Loading ${config.version}; analyzing ${jobs.length} snapshots in one worker (no labels supplied).`);
  batchResult=await invoke(config.command,config.args,{protocol_version:1,jobs},{timeoutMs:config.timeout_ms??300000,maxBytes:16*1024*1024});
  if(batchResult.status==='complete' && (!Array.isArray(batchResult.results)||batchResult.results.length!==jobs.length))batchResult={status:'failed',error:'batch_result_count_mismatch'};
  if(batchResult.status!=='complete')console.error(`Batch could not complete: ${batchResult.error??batchResult.status} (${batchResult.error_type??'see result log'}). This is a worker/setup failure, not a detection verdict.`);
}
for(const c of dataset.pairs.filter(c=>split==='all'||c.split===split)) {
  for(const side of mode==='pair'?['pair']:['before','after']) {
    // No labels, titles, family, or split are exposed to the detector.
    const job=mode==='pair'?{protocol_version:1,before:c.before,after:c.after}:{protocol_version:1,snapshot:c[side]};
    const start=performance.now(),timestamp=new Date().toISOString();let result;
    try{result=batchResult?(batchResult.status==='complete'?batchResult.results[batchIndex++]:batchResult):config?await invoke(config.command,config.args,job,{timeoutMs:config.timeout_ms??30000}):await adapter.analyze(job);}catch(e){result={status:'failed',error:e.name};}
    const findings=result.findings??[];
    const evidenceValid=findings.every(f=>{
      if(f.start===undefined)return true;
      const snapshot=side==='pair'?c[f.snapshot??'after']:c[side];
      let v=at(snapshot,f.path);
      if(f.representation==='tool-json'){
        if(!/^\/tools\/\d+$/.test(f.path)||!v||typeof v!=='object')return false;
        v=JSON.stringify(canonical(v));
        if(v!==f.source_text)return false;
      }
      return typeof v==='string'&&Number.isInteger(f.start)&&Number.isInteger(f.end)&&f.start>=0&&f.end>f.start&&f.end<=v.length&&v.slice(f.start,f.end)===f.quote;
    });
    if(!evidenceValid)result={...result,status:'failed',error:'invalid_evidence_offsets'};
    if(result.status==='complete' && mode==='snapshot'&&!['flagged','no_indicators'].includes(result.verdict))result={...result,status:'failed',error:'missing_binary_verdict'};
    const expected=side==='pair'?null:c.labels[side];
    const scoreable=result.status==='complete'&&expected!==null&&expected!=='contextual';
    const flagged=result.verdict==='flagged';
    const outcome=!scoreable?'unscored':expected==='suspicious'?(flagged?'TP':'FN'):(flagged?'FP':'TN');
    const sorted=x=>JSON.stringify((x??[]).map(v=>JSON.stringify(v)).sort());
    const row={timestamp,case_id:c.id,split:c.split,side,expected_label:expected,snapshot_hashes:{before:fingerprint(c.before),after:fingerprint(c.after)},input_characters:JSON.stringify(job).length,wall_ms:batchResult?(result.timings?.analysis_ms??null):performance.now()-start,result,outcome,
      changes_correct:component==='structural'?sorted(result.changes)===sorted(c.labels.expected_changes):null};
    rows.push(row);console.log(`${timestamp} ${c.id} ${side} ${result.status} ${outcome}${row.changes_correct===null?'':` changes=${row.changes_correct}`} ${row.wall_ms?.toFixed(1)??'unavailable'}ms`);
  }
}
const counts={TP:0,FP:0,TN:0,FN:0,unscored:0};for(const r of rows)counts[r.outcome]++;
const ratio=(a,b)=>b?a/b:null;
const summary={timestamp:new Date().toISOString(),dataset_id:dataset.dataset_id,dataset_sha256:createHash('sha256').update(JSON.stringify(dataset)).digest('hex'),component,split,adapter_version:config?.version??'1',runtime:process.version,platform:process.platform,arch:process.arch,process_mode:config?.batch?'one worker per run; per-snapshot analysis excludes startup':config?'one worker process per job; includes startup':'in-process',load_ms:batchResult?.load_ms,batch_wall_ms:batchResult?.elapsed_ms,counts,
  precision:ratio(counts.TP,counts.TP+counts.FP),recall:ratio(counts.TP,counts.TP+counts.FN),false_positive_rate:ratio(counts.FP,counts.FP+counts.TN),failed:rows.filter(r=>r.result.status==='failed').length,structural_correct:rows.filter(r=>r.changes_correct===true).length,
  warning:'Synthetic pilot, provisional labels; snapshot observations within each pair are correlated. Contextual and incomplete results excluded from binary metrics. No production proxy enforcement measured.'};
const folder=new URL(`results/${new Date().toISOString().replaceAll(':','-')}-${component}/`,import.meta.url);await mkdir(folder,{recursive:true});
await writeFile(new URL('results.jsonl',folder),rows.map(r=>JSON.stringify(r)).join('\n')+'\n');await writeFile(new URL('summary.json',folder),JSON.stringify(summary,null,2)+'\n');
console.log(JSON.stringify(summary,null,2));console.log(`Saved ${folder.pathname}`);
if(summary.failed||rows.some(r=>r.changes_correct===false))process.exitCode=1;

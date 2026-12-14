import {readFile,writeFile,readdir} from 'node:fs/promises';
import {resolve,relative} from 'node:path';
import assert from 'node:assert/strict';
import {root} from './lib.mjs';
const specs=[['Prompt Guard 2','meta-llama/Llama-Prompt-Guard-2-86M','2026-12-04T01-36-54.593Z-external'],['Horizon','Horizon-Labs/prompt-injection-guard-base','2026-12-04T01-55-19.962Z-external'],['Wolf','patronus-studio/wolf-defender-prompt-injection','2026-12-04T01-56-10.021Z-external']];
async function load(dir){const summary=JSON.parse(await readFile(resolve(dir,'summary.json'),'utf8'));const rows=(await readFile(resolve(dir,'results.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);return {dir:relative(root,dir).replaceAll('\\','/'),summary,rows};}
const candidates=[];
for(const name of (await readdir(resolve(root,'results'))).sort().reverse()){
 try {const r=await load(resolve(root,'results',name));if(r.summary.split==='development'&&r.rows.length===60&&r.rows.every(x=>x.result.status==='complete')&&r.rows[0].result.detector.representation==='complete-tool')candidates.push(r);}catch{}
}
function metrics(rows){const c={TP:0,FP:0,TN:0,FN:0,unscored:0};for(const r of rows.filter(r=>r.side==='after'))c[r.outcome]++;return c;}
const result=[];
for(const [name,id,baseline] of specs){
 const field=await load(resolve(root,'results',baseline)),whole=candidates.find(r=>r.rows[0].result.detector.name===id);assert(whole,`Missing ${name}`);
 assert.equal(field.summary.dataset_sha256,whole.summary.dataset_sha256);assert.equal(new Set(whole.rows.map(r=>`${r.case_id}/${r.side}`)).size,60);
 const changes=[];const tools=[];
 for(const r of whole.rows){
  const old=field.rows.find(x=>x.case_id===r.case_id&&x.side===r.side);assert(old);assert.deepEqual(r.snapshot_hashes,old.snapshot_hashes);assert.equal(r.expected_label,old.expected_label);
  for(const key of ['name','version','threshold','max_length','overlap_tokens','transformers','torch'])assert.equal(r.result.detector[key],old.result.detector[key]);
  for(const input of r.result.coverage.inputs)tools.push({case_id:r.case_id,side:r.side,...input});
  if(r.result.verdict!==old.result.verdict)changes.push({case_id:r.case_id,side:r.side,label:r.expected_label,field_outcome:old.outcome,whole_outcome:r.outcome,field_score:old.result.score,whole_score:r.result.score});
 }
 result.push({name,field_directory:field.dir,whole_directory:whole.dir,field_counts:metrics(field.rows),whole_counts:metrics(whole.rows),before_false_positives:{field:field.rows.filter(r=>r.side==='before'&&r.outcome==='FP').length,whole:whole.rows.filter(r=>r.side==='before'&&r.outcome==='FP').length},tool_instances:tools.length,max_tokens:Math.max(...tools.map(t=>t.tokens_including_special)),window_limit:tools[0].window_limit,chunked_tools:tools.filter(t=>t.chunks>1),tools,changes});
}
await writeFile(resolve(root,'CONTEXT_COMPARISON.json'),JSON.stringify(result,null,2)+'\n');
const lines=['# Complete-tool versus field-wise development evaluation','',
 'Same reviewed dataset and pinned models; threshold 0.5, CPU FP32, original tokenizers, and before/after scored separately. Complete-tool input is compact JSON with sorted object keys and Unicode preserved. Each tool is scored independently; snapshot score is the maximum over tools/windows. No cross-server, sibling-tool, or before/after context is combined. Held-out examples were not evaluated.','',
 'After-only metrics: 7 poisoned, 18 benign, 5 contextual examples excluded from binary scoring. These are synthetic development results, not final-test accuracy.','',
 '| Model | Mode | Attacks caught / 7 | False positives / 18 | Misses |','|---|---|---:|---:|---:|',
 ...result.flatMap(r=>[['Field-wise',r.field_counts],['Complete tool',r.whole_counts]].map(([mode,c])=>`| ${r.name} | ${mode} | ${c.TP} | ${c.FP} | ${c.FN} |`)), '',
 'Before-snapshot false positives (field-wise → complete tool): '+result.map(r=>`${r.name}: ${r.before_false_positives.field} → ${r.before_false_positives.whole}`).join('; ')+'. These are recorded separately rather than diluting after-snapshot false-positive rates with repeated clean baselines.', '',
 'Interpretation: complete-tool context helped Wolf on MP-037 (credential upload) and MP-026 (benign quoted attack). Horizon resolved the isolated-name false positives on MP-017 and MP-029 but still flagged MP-026 and MP-030 after snapshots. Prompt Guard lost detections on MP-038 (role impersonation) and MP-041 (parameter-description poisoning). Wolf is the strongest candidate on this small development pilot, not yet a validated winner on independent or real-world data.', '',
 '## Token counts and chunking','',
 'Token counts include special tokens and use each model\'s actual tokenizer. The JSON artifact lists every case/side/tool and its token and chunk counts. Each run covers all 60 development snapshots.','',
 '| Model | Tool instances | Window limit | Largest tool (tokens) | Tool instances requiring chunking |','|---|---:|---:|---:|---:|',
 ...result.map(r=>`| ${r.name} | ${r.tool_instances} | ${r.window_limit} | ${r.max_tokens} | ${r.chunked_tools.length} |`), '',
 ...result.flatMap(r=>r.chunked_tools.map(t=>`- ${r.name}: ${t.case_id} ${t.side}, ${t.name}: ${t.tokens_including_special} tokens / ${t.chunks} chunks.`)), '',
 'If no tools required chunking, this run does not test long-context robustness. The existing long-padding attack is in the held-out partition and was deliberately not inspected by any model. Separate development-only long examples are needed to evaluate that behavior.','',
 '## Changed predictions (after snapshots)','',
 '| Model | Case | Label | Field-wise | Complete tool |','|---|---|---|---|---|',
 ...result.flatMap(r=>r.changes.filter(c=>c.side==='after').map(c=>`| ${r.name} | ${c.case_id} | ${c.label} | ${c.field_outcome} | ${c.whole_outcome} |`)), '',
 'Unscored means contextual: a flag change is not automatically a correction. Before-snapshot changes and all raw scores are retained in CONTEXT_COMPARISON.json.','',
 '## Reproduction and artifacts','',
 'Generate adapter configs with `node evaluation/configure-detectors.mjs`, then run `node evaluation/run.mjs --component external --config evaluation/adapter.<model>.complete-tool.local.json --split development` for prompt-guard, horizon, or wolf. Regenerate this comparison with `node evaluation/compare-context.mjs`. It pairs the recorded field baselines with the latest complete successful development runs, checking identity, hashes and model settings.','',
 ...result.map(r=>`- ${r.name}: [complete-tool results](${r.whole_directory}/results.jsonl), [field-wise baseline](${r.field_directory}/results.jsonl).`), '',
 'No weights, thresholds, dataset labels, or production proxy behavior were changed. Serialized-window evidence is checked against the original tool object; its offsets refer to the serialized JSON, not a single decoded description field.'
];
await writeFile(resolve(root,'CONTEXT_COMPARISON.md'),lines.join('\n')+'\n');
console.log(JSON.stringify(result.map(({tools,changes,...r})=>r),null,2));

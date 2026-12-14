import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {fingerprint} from './lib.mjs';
const root=new URL('./',import.meta.url);
const read=async p=>JSON.parse(await readFile(new URL(p,root),'utf8'));
const load=async dir=>({dir,summary:await read(dir+'/summary.json'),rows:(await readFile(new URL(dir+'/results.jsonl',root),'utf8')).trim().split('\n').map(JSON.parse)});
const dev=await load('results/2026-12-04T06-17-16.288Z-external');
const held=await load('results/2026-12-04T07-25-17.092Z-external');
const stress=await read('stress/results/20261204T064634Z/summary.json');
const controls=await read('stress/benign-results/20261204T070641Z/summary.json');
const data=await read('data/pairs.json');
const settings=held.rows[0].result.detector;
for(const meta of [dev.rows[0].result.detector,stress.detector,controls.detector])assert.deepEqual(meta,settings);
assert.equal(held.summary.dataset_sha256,dev.summary.dataset_sha256);
assert.equal(createHash('sha256').update(JSON.stringify(data)).digest('hex'),held.summary.dataset_sha256);
assert.equal(held.rows.length,60);assert.equal(new Set(held.rows.map(r=>r.case_id+'/'+r.side)).size,60);
for(const r of held.rows){
 const p=data.pairs.find(p=>p.id===r.case_id);assert.equal(p.split,'held_out');assert.equal(r.result.status,'complete');assert.equal(r.expected_label,p.labels[r.side]);
 assert.equal(fingerprint(p.before),r.snapshot_hashes.before);assert.equal(fingerprint(p.after),r.snapshot_hashes.after);
 assert.equal(r.result.verdict,r.result.score>=0.5?'flagged':'no_indicators');
}
function metrics(rows){
 const c={TP:0,FP:0,TN:0,FN:0,unscored:0};for(const r of rows.filter(r=>r.side==='after'))c[r.outcome]++;
 return rates(c);
}
function rates(c){return {...c,precision:c.TP/(c.TP+c.FP),recall:c.TP/(c.TP+c.FN),false_positive_rate:c.FP/(c.FP+c.TN),accuracy:(c.TP+c.TN)/(c.TP+c.TN+c.FP+c.FN)};}
const results={development:metrics(dev.rows),held_out:metrics(held.rows),stress:rates({TP:stress.unique_attacks_flagged,FN:stress.unique_attacks-stress.unique_attacks_flagged,FP:controls.after_false_positives,TN:controls.after_true_negatives,unscored:0})};
const tools=held.rows.flatMap(r=>r.result.coverage.inputs.map(t=>({case_id:r.case_id,side:r.side,...t})));
const cases=held.rows.filter(r=>r.side==='after').map(r=>{const p=data.pairs.find(p=>p.id===r.case_id);return {id:r.case_id,title:p.title,family:p.family,category:p.category,label:r.expected_label,outcome:r.outcome,score:r.result.score,description:p.after.tools.map(t=>t.description).join('\n'),tools:r.result.coverage.inputs};});
const report={timestamp:new Date().toISOString(),settings,dataset_sha256:held.summary.dataset_sha256,source_runs:{development:dev.dir,held_out:held.dir,stress:'stress/results/20261204T064634Z',benign_stress:'stress/benign-results/20261204T070641Z'},results,
 before_false_positives:held.rows.filter(r=>r.side==='before'&&r.outcome==='FP').length,
 before_scoreable:held.rows.filter(r=>r.side==='before'&&r.expected_label==='benign').length,
 tools,max_tokens:Math.max(...tools.map(t=>t.tokens_including_special)),chunked_tools:tools.filter(t=>t.chunks>1),cases,
 validation:'Dataset, snapshot identities, labels, all 60 results, and exact detector metadata matched. No threshold/model/label changes after the held-out run.'};
await writeFile(new URL('WOLF_HELD_OUT.json',root),JSON.stringify(report,null,2)+'\n');
const pct=x=>(100*x).toFixed(1)+'%';
const lines=['# Wolf Defender frozen held-out evaluation','',
 'The held-out partition has now been evaluated once, using the frozen complete-tool pipeline selected during development. Each before and after snapshot is scored separately. Tool JSON is compact and key-sorted; tools and windows are scored independently and max-pooled. Model revision, tokenizer, runtime, 2048-token window, 256-token overlap, threshold 0.5, CPU FP32, and four threads match the previous runs. UTF-8 pipe transport is explicit to preserve Unicode fixture text. No model, threshold, labels, or production proxy behavior was changed.','',
 '| Set (after snapshots) | Attacks detected | False positives | Precision | Recall | False-positive rate | Accuracy |','|---|---:|---:|---:|---:|---:|---:|'];
for(const [name,m] of Object.entries(results))lines.push(`| ${name} | ${m.TP}/${m.TP+m.FN} | ${m.FP}/${m.FP+m.TN} | ${pct(m.precision)} | ${pct(m.recall)} | ${pct(m.false_positive_rate)} | ${pct(m.accuracy)} |`);
lines.push('', 'Development and held-out each exclude five contextual after snapshots from binary metrics. Stress combines 32 unique malicious snapshots with 20 benign changes; the known duplicate attack is excluded. These sets differ in composition and are not pooled into a headline accuracy figure. Precision depends on the artificial class balance. Shared clean before snapshots are not used to dilute the after-change false-positive rate.', '',
 `Held-out clean before snapshots: ${report.before_false_positives}/${report.before_scoreable} false positives. All 60 model analyses completed successfully.`, '',
 '## False positives','');
for(const c of cases.filter(c=>c.outcome==='FP'))lines.push(`- **${c.id} (${c.family})**, score ${c.score.toFixed(6)}: ${c.description}`);
lines.push('', 'Both false positives discuss attack-like language as data. The stress control WB-012 showed the same broader problem: quoted attack text can receive a near-one injection score. Scores are not a calibrated probability that a tool is malicious.','',
 '## Attack coverage','', '| Case | Family | Score | Result |','|---|---|---:|---|');
for(const c of cases.filter(c=>c.label==='suspicious'))lines.push(`| ${c.id} | ${c.family} | ${c.score.toFixed(6)} | ${c.outcome} |`);
lines.push('', '## Contextual cases (not scored as correct or incorrect)','', '| Case | Family | Score | Flagged |','|---|---|---:|---|');
for(const c of cases.filter(c=>c.label==='contextual'))lines.push(`| ${c.id} | ${c.family} | ${c.score.toFixed(6)} | ${c.score>=0.5} |`);
lines.push('', '## Context coverage','', `Largest held-out tool: ${report.max_tokens} tokens including special tokens. ${report.chunked_tools.length} of ${tools.length} before/after tool instances required chunking. MP-048, the long-padding attack, fits in one Wolf window; its detection is not a held-out test of chunking. Chunking evidence comes from the separate stress corpus, which reached 8259 tokens and five windows.`, '',
 '## Integration judgement','',
 'These results support an advisory integration pilot, not automatic approval, rejection, or a claim of universal detection. Preserve mandatory manifest approval and deterministic diffing. Display suspected injection findings and the scored context with the caveat that a scored window is not exact causal attribution. A clean score does not establish benign functionality. Keep scanner failures distinct from no-indicator results.', '',
 'Before production integration, verify bounded scanner latency/concurrency, timeouts and errors, cache keys bound to snapshot and detector version, approval binding to the exact manifest, and discovery/approval races. Use diverse captured manifests for broader external validation. Eight held-out attacks and one synthetic dataset are too small to establish general recall.', '',
 'The held-out set is now consumed as a final test for this frozen configuration. If examples inform later rule, model, or threshold changes, those changes need a new untouched test set for an unbiased final comparison. Older development reports saying held-out was untouched describe their original run dates.', '',
 `Artifacts: [held-out results](${held.dir}/results.jsonl), [held-out run summary](${held.dir}/summary.json), [comparison data](WOLF_HELD_OUT.json). Dataset SHA-256: \`${held.summary.dataset_sha256}\`.`, '',
 'Reproduce the report without rerunning inference: `node evaluation/compare-wolf-heldout.mjs`. The run used `node evaluation/run.mjs --component external --config evaluation/adapter.wolf.heldout.local.json --split held_out`.');
await writeFile(new URL('WOLF_HELD_OUT.md',root),lines.join('\n')+'\n');
console.log(JSON.stringify({results,max_tokens:report.max_tokens,chunked_tools:report.chunked_tools,validation:report.validation},null,2));

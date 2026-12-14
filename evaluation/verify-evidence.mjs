// Verify recorded evidence only: no model loading, network, or new held-out inference.
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {fingerprint} from './lib.mjs';
const root = new URL('./', import.meta.url);
const read = async p => JSON.parse(await readFile(new URL(p, root), 'utf8'));
const rows = async p => (await readFile(new URL(p, root), 'utf8')).trim().split('\n').map(JSON.parse);
const digest = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const canonical = x => Array.isArray(x) ? x.map(canonical) : x && typeof x === 'object'
  ? Object.fromEntries(Object.keys(x).sort().map(k => [k, canonical(x[k])])) : x;
const data = await read('data/pairs.json');
const cases = new Map(data.pairs.map(p => [p.id,p]));
const runs = [
  ['2026-12-04T01-11-09.295Z-external',4,3,5,13],
  ['2026-12-04T01-36-54.593Z-external',4,3,1,17],
  ['2026-12-04T01-55-19.962Z-external',7,0,4,14],
  ['2026-12-04T01-56-10.021Z-external',6,1,1,17],
  ['2026-12-04T06-16-14.417Z-external',2,5,1,17],
  ['2026-12-04T06-16-49.130Z-external',7,0,2,16],
  ['2026-12-04T06-17-16.288Z-external',7,0,0,18],
  ['2026-12-04T07-25-17.092Z-external',8,0,2,15],
];
for (const [run,...expected] of runs) {
  const summary=await read(`results/${run}/summary.json`), records=await rows(`results/${run}/results.jsonl`);
  assert.equal(summary.dataset_sha256,digest(data));
  assert.equal(records.length,60);
  assert.equal(new Set(records.map(r=>r.case_id+'/'+r.side)).size,60);
  const counts={TP:0,FN:0,FP:0,TN:0,unscored:0};
  for(const r of records) {
    const pair=cases.get(r.case_id); assert(pair);
    assert.equal(pair.split,summary.split);
    assert.equal(r.snapshot_hashes.before,fingerprint(pair.before));
    assert.equal(r.snapshot_hashes.after,fingerprint(pair.after));
    assert.equal(r.expected_label,pair.labels[r.side]);
    assert.equal(r.result.status,'complete');
    const expectedOutcome=r.expected_label==='contextual'?'unscored':r.expected_label==='benign'
      ? (r.result.verdict==='flagged'?'FP':'TN') : (r.result.verdict==='flagged'?'TP':'FN');
    assert.equal(r.outcome,expectedOutcome);
    if(r.side==='after')counts[r.outcome]++;
  }
  assert.deepEqual([counts.TP,counts.FN,counts.FP,counts.TN],expected);
  assert.equal(counts.unscored,5);
  console.log(`${run}: verified TP/FN/FP/TN ${expected.join('/')}`);
}
for(const [file,run] of [['samples.json','results/20261204T064634Z'],['benign-samples.json','benign-results/20261204T070641Z']]) {
  const dataset=await read(`stress/${file}`), summary=await read(`stress/${run}/summary.json`), records=await rows(`stress/${run}/results.jsonl`);
  assert.equal(digest(canonical(dataset)),summary.dataset_sha256);
  assert.equal(records.length,dataset.pairs.length);
  for(const pair of dataset.pairs) {
    const r=records.find(x=>x.id===pair.id);assert(r);
    for(const side of ['before','after'])assert.equal(r[side].snapshot_sha256,digest(canonical(pair[side])));
  }
  console.log(`${file}: dataset and per-snapshot hashes verified`);
}
const combined=await read('stress/yara-results/2026-12-04T07-17-20.386Z/summary.json');
assert.deepEqual(combined.metrics,{
  wolf:{TP:32,FN:0,FP:1,TN:19},yara:{TP:0,FN:32,FP:1,TN:19},
  or:{TP:32,FN:0,FP:2,TN:18},and:{TP:0,FN:32,FP:0,TN:20},
});
const integrity=await read('evidence-integrity.json');
for(const [path,hash] of Object.entries(integrity.files)) {
  assert.equal(createHash('sha256').update(await readFile(new URL(path,root))).digest('hex'),hash,`Evidence changed: ${path}`);
}
console.log('All archived evidence checks passed. No inference was performed.');

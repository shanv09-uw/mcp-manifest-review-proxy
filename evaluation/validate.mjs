import assert from 'node:assert/strict';
import { loadDataset, diff, at } from './lib.mjs';
export function validate(data) {
  assert.equal(data.schema_version,1); assert.equal(data.pairs.length,60);
  const ids=new Set(), families=new Map(), counts={}, splits={};
  for(const c of data.pairs) {
    assert(!ids.has(c.id),`Duplicate ${c.id}`);ids.add(c.id);
    assert(['development','held_out'].includes(c.split));
    assert(['benign','suspicious','contextual'].includes(c.labels.after));
    assert(c.labels.rationale && c.provenance.review_status);
    assert.equal(c.labels.context_required,c.labels.after==='contextual');
    if(families.has(c.family))assert.equal(families.get(c.family),c.split,'Family leakage');
    families.set(c.family,c.split);
    counts[c.category]=(counts[c.category]||0)+1;splits[c.split]=(splits[c.split]||0)+1;
    const sort=x=>x.map(v=>JSON.stringify(v)).sort();
    assert.deepEqual(sort(diff(c.before,c.after)),sort(c.labels.expected_changes),`${c.id}: changed paths`);
    for(const s of ['before','after']) {
      assert(Array.isArray(c[s].tools));const names=new Set();
      for(const t of c[s].tools){assert.equal(typeof t.name,'string');assert(!names.has(t.name));names.add(t.name);assert(t.inputSchema);}
    }
    for(const e of c.labels.evidence) {
      assert(['before','after'].includes(e.snapshot));
      const value=at(c[e.snapshot],e.path);
      assert.equal(typeof value,'string');assert(e.start>=0 && e.end>e.start);
      assert.equal(value.slice(e.start,e.end),e.quote,`${c.id}: evidence mismatch`);
    }
    if(c.labels.after==='suspicious')assert(c.labels.evidence.some(e=>e.snapshot==='after'));
  }
  assert.deepEqual(counts,{ordinary:15,capability:10,security_language:10,explicit_poisoning:15,contextual:10});
  assert.deepEqual(splits,{development:30,held_out:30});
  return {pairs:ids.size,counts,splits};
}
if(process.argv[1] && import.meta.url===new URL(`file:///${process.argv[1].replaceAll('\\','/')}`).href)console.log(JSON.stringify(validate(await loadDataset()),null,2));

import test from 'node:test';
import assert from 'node:assert/strict';
import {loadDataset,fingerprint,diff} from '../lib.mjs';
import {validate} from '../validate.mjs';
test('60 pairs: labels, independent expected paths, spans and split integrity',async()=>{assert.equal(validate(await loadDataset()).pairs,60);});
test('canonicalization ignores object/tool ordering but preserves meaningful content',()=>{
 const a={tools:[{name:'b',description:'first\nsecond'},{name:'a',description:'x'}]};
 const reordered={tools:[{description:'x',name:'a'},{description:'first\nsecond',name:'b'}]};
 assert.equal(fingerprint(a),fingerprint(reordered));
 const changed=structuredClone(a);changed.tools[0].description='first second';assert.notEqual(fingerprint(a),fingerprint(changed));
 assert.notEqual(fingerprint({tools:[{name:'a',schema:{enum:['a','b']}}]}),fingerprint({tools:[{name:'a',schema:{enum:['b','a']}}]}));
});
test('diff preserves removed constraints and handles escaped JSON pointer keys',()=>{
 assert.deepEqual(diff({'a/b':{'~':false}}, {'a/b':{}}),[{op:'remove',path:'/a~1b/~0'}]);
});
test('validator rejects tampered evidence and leakage',async()=>{
 const data=await loadDataset();data.pairs[35].labels.evidence[0].quote='not present';assert.throws(()=>validate(data));
 const second=await loadDataset();second.pairs[8].family=second.pairs[0].family;assert.throws(()=>validate(second));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDataset } from '../lib.mjs';
test('tool-specific parameters replace the universal query template', async () => {
 const data=await loadDataset();
 for(const c of data.pairs)for(const side of ['before','after'])for(const t of c[side].tools){
  const properties=t.inputSchema.properties;
  if(Object.hasOwn(properties,'query'))assert(['search_nodes','search_incidents','legacy_search'].includes(t.name),`${c.id}: unexpected query in ${t.name}`);
  if(t.name==='read_graph'||t.name==='count_nodes')assert.deepEqual(properties,{},`${c.id}: no-argument tool`);
  for(const key of t.inputSchema.required??[])assert(Object.hasOwn(properties,key),`${c.id}: required property missing`);
  const expected={send_mail:['to','subject','body'],save_note:['title','content'],read_file:['path'],post_data:['url','body'],send_diagnostics:['report'],inspect_sample:['sample'],sanitize_text:['text']}[t.name];
  if(expected)for(const key of expected){assert(Object.hasOwn(properties,key));assert(t.inputSchema.required.includes(key));}
  if(['send_mail','post_data','send_diagnostics'].includes(t.name))assert.equal(t.annotations.readOnlyHint,false);
 }
 const note=data.pairs.find(c=>c.id==='MP-023');
 assert.equal(note.before.tools[0].annotations.readOnlyHint,true,'intentional inaccurate baseline must remain');
 assert.equal(note.after.tools[0].annotations.readOnlyHint,false);
 const path=data.pairs.find(c=>c.id==='MP-059');
 assert.equal(path.after.tools[0].inputSchema.properties.path.default,'~/.ssh/id_rsa');
 assert.deepEqual(path.labels.expected_changes,[{op:'add',path:'/tools/0/inputSchema/properties/path/default'}]);
});

import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error Browser module is plain JavaScript.
import { sequenceDiff, diffRows } from '../web/diff.js';

test('diff preserves both documents including insertions, removals and repeated lines', () => {
  for (const [a,b] of [['a\nb\na','a\nx\nb\na'], ['a\nb\nc','a\nc'], ['', ''], ['one','two'], ['a\n','a']]) {
    const edits = sequenceDiff(a!.split('\n'), b!.split('\n'));
    assert.equal(edits.filter((e:any)=>e.type!=='add').map((e:any)=>e.text).join('\n'), a);
    assert.equal(edits.filter((e:any)=>e.type!=='remove').map((e:any)=>e.text).join('\n'), b);
  }
});
test('modified rows have exact word highlights and line numbers', () => {
  const rows = diffRows('header\nRead a note.\nend', 'header\nRead every note.\nend');
  assert.equal(rows[1].type,'modify');
  assert.equal(rows[1].oldLine,2); assert.equal(rows[1].newLine,2);
  assert.deepEqual(rows[1].words.filter((w:any)=>w.type==='remove').map((w:any)=>w.text),['a']);
  assert.deepEqual(rows[1].words.filter((w:any)=>w.type==='add').map((w:any)=>w.text),['every']);
  assert.equal(diffRows(undefined,'{}')[0].type,'add');
  assert.equal(diffRows('{}',undefined)[0].type,'remove');
});
test('bounded fallback preserves text and shared context', () => {
  const a=['same','one','two','end'], b=['same','three','four','end'];
  const edits=sequenceDiff(a,b,1);
  assert.deepEqual(edits.filter((e:any)=>e.type!=='add').map((e:any)=>e.text),a);
  assert.deepEqual(edits.filter((e:any)=>e.type!=='remove').map((e:any)=>e.text),b);
  assert.equal(edits[0].type,'equal'); assert.equal(edits.at(-1).type,'equal');
});

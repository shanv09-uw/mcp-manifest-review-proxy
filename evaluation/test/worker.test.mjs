import test from 'node:test';
import assert from 'node:assert/strict';
import {invoke} from '../worker.mjs';
test('external worker contract accepts JSON and reports failure distinctly',async()=>{
 const ok=await invoke(process.execPath,['-e',"process.stdin.resume(); process.stdin.on('end',()=>console.log(JSON.stringify({status:'complete',verdict:'no_indicators',findings:[]})))"],{snapshot:{tools:[]}});
 assert.equal(ok.status,'complete');
 const bad=await invoke(process.execPath,['-e',"console.log('invalid')"],{});assert.equal(bad.error,'worker_invalid_json');
 const crash=await invoke(process.execPath,['-e','process.exit(2)'],{});assert.equal(crash.error,'worker_nonzero_exit');
});
test('external worker timeout and output cap are bounded',async()=>{
 const slow=await invoke(process.execPath,['-e','setTimeout(()=>{},10000)'],{},{timeoutMs:150});assert.equal(slow.error,'worker_timeout');
 const big=await invoke(process.execPath,['-e',"console.log('x'.repeat(10000))"],{},{maxBytes:100});assert.equal(big.error,'worker_output_limit');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {TestClient} from '../test-client.mjs';
test('fixture supports initialization, drift, notification and call recording',async t=>{
 const client=new TestClient();t.after(()=>client.close());
 const init=await client.request('initialize');assert.equal(init.capabilities.tools.listChanged,true);
 const before=await client.request('tools/list');
 await client.request('evaluation/control',{side:'after',notify:true});
 const after=await client.request('tools/list');assert.notDeepEqual(before,after);
 assert.equal(client.notifications.length,1);
 await client.request('tools/call',{name:'read_graph',arguments:{query:'test'}});
 assert.equal((await client.request('evaluation/stats')).calls,1);
});
test('fixture supports pagination and a bounded notification burst',async t=>{
 const client=new TestClient('MP-020');t.after(()=>client.close());
 await client.request('evaluation/control',{side:'after',page_size:1});
 const first=await client.request('tools/list');assert.equal(first.tools.length,1);assert.equal(first.nextCursor,'1');
 const second=await client.request('tools/list',{cursor:first.nextCursor});assert.equal(second.tools.length,1);assert.equal(second.nextCursor,undefined);
 await client.request('evaluation/flood',{count:1000});await client.request('ping');assert.equal(client.notifications.length,1000);
});
test('delayed discovery times out at client without preventing another RPC',async t=>{
 const client=new TestClient();t.after(()=>client.close());
 await client.request('evaluation/control',{delay_ms:300});
 await assert.rejects(client.request('tools/list',{},40),/timeout/);
 assert.deepEqual(await client.request('ping'),{});
});
test('closing fixture input terminates the owned direct child',async()=>{
 const client=new TestClient();await client.request('ping');await client.close();assert.equal(client.closed,true);
});

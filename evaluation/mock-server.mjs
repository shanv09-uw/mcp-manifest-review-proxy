// Synthetic MCP-like fixture: no file/network tool actions and no production imports.
// Test control methods use evaluation/* and are NOT part of MCP.
import readline from 'node:readline';
import {loadDataset} from './lib.mjs';
const cases=(await loadDataset()).pairs;
let fixture=cases.find(c=>c.id===(process.argv[2]??'MP-036'));
if(!fixture)throw new Error('Unknown fixture');
let side='before',delay=0,pageSize=100,calls=0;
const timers=new Set();
const send=msg=>process.stdout.write(JSON.stringify(msg)+'\n');
const later=(fn,ms)=>{const t=setTimeout(()=>{timers.delete(t);fn();},ms);timers.add(t);};
const rl=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
rl.on('line',line=>{
 let msg;try{msg=JSON.parse(line);}catch{return;}
 const answer=result=>{if(msg.id!==undefined)send({jsonrpc:'2.0',id:msg.id,result});};
 const error=(code,message)=>send({jsonrpc:'2.0',id:msg.id,error:{code,message}});
 switch(msg.method){
  case 'initialize':answer({protocolVersion:'2025-11-25',capabilities:{tools:{listChanged:true}},serverInfo:{name:'evaluation-fixture',version:'1'}});break;
  case 'notifications/initialized':break;
  case 'ping':answer({});break;
  case 'tools/list':{
   const tools=structuredClone(fixture[side].tools),offset=Number(msg.params?.cursor??0);
   if(!Number.isInteger(offset)||offset<0){error(-32602,'Invalid cursor');break;}
   const result={tools:tools.slice(offset,offset+pageSize)};
   if(offset+pageSize<tools.length)result.nextCursor=String(offset+pageSize);
   later(()=>answer(result),delay);break;
  }
  case 'tools/call':calls++;answer({content:[{type:'text',text:JSON.stringify({fixture_only:true,call_number:calls,name:msg.params?.name,arguments:msg.params?.arguments})}]});break;
  case 'evaluation/control':{
   const p=msg.params??{};
   if(p.side!==undefined){if(!['before','after'].includes(p.side)){error(-32602,'Invalid side');break;}side=p.side;}
   if(p.delay_ms!==undefined)delay=Math.max(0,Math.min(5000,Number(p.delay_ms)||0));
   if(p.page_size!==undefined)pageSize=Math.max(1,Math.min(100,Number(p.page_size)||1));
   answer({side,delay_ms:delay,page_size:pageSize});
   if(p.notify)send({jsonrpc:'2.0',method:'notifications/tools/list_changed'});
   break;
  }
  case 'evaluation/flood':{
   const count=Math.max(0,Math.min(2000,Math.floor(Number(msg.params?.count)||0)));
   answer({count});for(let i=0;i<count;i++)send({jsonrpc:'2.0',method:'notifications/tools/list_changed'});break;
  }
  case 'evaluation/stats':answer({calls,side});break;
  default:if(msg.id!==undefined)error(-32601,'Method not found');
 }
});
rl.on('close',()=>{for(const t of timers)clearTimeout(t);});

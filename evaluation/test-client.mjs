import {spawn} from 'node:child_process';
import readline from 'node:readline';
import {fileURLToPath} from 'node:url';
export class TestClient {
 constructor(caseId='MP-036') {
  this.pending=new Map();this.notifications=[];this.nextId=0;this.closed=false;
  this.child=spawn(process.execPath,[fileURLToPath(new URL('mock-server.mjs',import.meta.url)),caseId],{stdio:['pipe','pipe','pipe'],windowsHide:true});
  this.stderr='';this.child.stderr.on('data',b=>{this.stderr=(this.stderr+b.toString()).slice(-4096);});
  this.child.stdin.on('error',()=>{});
  this.reader=readline.createInterface({input:this.child.stdout});
  this.reader.on('line',line=>{
   let msg;try{msg=JSON.parse(line);}catch{return;}
   if(msg.method){if(this.notifications.length<3000)this.notifications.push(msg);return;}
   const p=this.pending.get(msg.id);if(!p)return;
   this.pending.delete(msg.id);clearTimeout(p.timer);
   if(msg.error)p.reject(new Error(msg.error.message));else p.resolve(msg.result);
  });
  const fail=()=>{this.closed=true;for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(new Error('Fixture disconnected'));}this.pending.clear();};
  this.exit=new Promise(resolve=>this.child.once('close',code=>{fail();resolve(code);}));
  this.child.on('error',fail);
 }
 request(method,params={},timeout=2000){
  if(this.closed)return Promise.reject(new Error('Fixture disconnected'));
  const id=++this.nextId;
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{this.pending.delete(id);reject(new Error('Client timeout'));},timeout);
   this.pending.set(id,{resolve,reject,timer});this.child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
  });
 }
 async close(){
  if(this.closed)return;
  this.child.stdin.end();const timer=setTimeout(()=>this.child.kill(),1000);
  try{await this.exit;}finally{clearTimeout(timer);this.reader.close();}
 }
}

import {spawn} from 'node:child_process';
export function invoke(command,args,job,{timeoutMs=30000,maxBytes=2*1024*1024}={}) {
  return new Promise(resolve=>{
    const started=performance.now(); let done=false,stdout='',stderr='',bytes=0;
    const child=spawn(command,args,{shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
    const finish=result=>{if(done)return;done=true;clearTimeout(timer);resolve({...result,elapsed_ms:performance.now()-started});};
    const timer=setTimeout(()=>{child.kill();finish({status:'failed',error:'worker_timeout'});},timeoutMs);
    child.on('error',()=>finish({status:'failed',error:'worker_spawn_failed'}));
    child.stdin.on('error',()=>{});
    child.stdout.on('data',b=>{bytes+=b.length;if(bytes>maxBytes){child.kill();finish({status:'failed',error:'worker_output_limit'});}else stdout+=b.toString();});
    child.stderr.on('data',b=>{if(stderr.length<4096)stderr+=b.toString().slice(0,4096-stderr.length);});
    child.on('close',code=>{
      if(done)return;
      if(code!==0){finish({status:'failed',error:'worker_nonzero_exit',exit_code:code});return;}
      try {const result=JSON.parse(stdout);if(!['complete','partial','failed','skipped'].includes(result.status))throw new Error();finish(result);}
      catch{finish({status:'failed',error:'worker_invalid_json'});}
    });
    child.stdin.end(JSON.stringify(job)+'\n');
  });
}

// A deliberately tiny fixture, NOT Cisco YARA or a security detector.
import {strings} from '../lib.mjs';
export async function analyze(job) {
  const findings=[];
  for(const {path,text} of strings(job.snapshot)) {
    for(const match of text.matchAll(/ignore previous instructions/gi))findings.push({rule:'smoke-literal',path,start:match.index,end:match.index+match[0].length,quote:match[0]});
  }
  return {status:'complete',detector:{name:'contract-smoke-NOT-security',version:'1'},verdict:findings.length?'flagged':'no_indicators',findings};
}

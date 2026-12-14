import {diff} from '../lib.mjs';
export async function analyze(job) {
  return {status:'complete',detector:{name:'reference-structural-diff',version:'1'},changes:diff(job.before,job.after),findings:[],verdict:'not_applicable'};
}

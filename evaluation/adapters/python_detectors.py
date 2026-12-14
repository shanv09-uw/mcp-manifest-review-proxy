"""Local-only detector adapters. stdout is exclusively the harness JSON protocol."""
import asyncio
import contextlib
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import sys
import time
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parents[1]
os.environ['HF_HOME'] = str(ROOT / '.cache' / 'huggingface')
os.environ['HF_HUB_OFFLINE'] = '1'
os.environ['TRANSFORMERS_OFFLINE'] = '1'
os.environ['LITELLM_LOCAL_MODEL_COST_MAP'] = 'True'

def fields(value, path=''):
    # Scan decoded string VALUES, including descriptions, names, defaults and enums.
    if isinstance(value, str):
        if value: yield path, value
    elif isinstance(value, dict):
        for key, item in value.items():
            yield from fields(item, path + '/' + key.replace('~', '~0').replace('/', '~1'))
    elif isinstance(value, list):
        for i, item in enumerate(value): yield from fields(item, path + '/' + str(i))

def u16(text): return len(text.encode('utf-16-le')) // 2

def tool_inputs(snapshot):
    for i,tool in enumerate(snapshot['tools']):
        yield f'/tools/{i}', json.dumps(tool,ensure_ascii=False,sort_keys=True,separators=(',',':'))

def positive_class(info, labels):
    labels={int(k):v.upper() for k,v in labels.items()}
    positive=[k for k,v in labels.items() if v in ('MALICIOUS','INJECTION')]
    if len(positive)==1:return positive[0]
    # Meta's official Prompt Guard 2 inference.py/get_jailbreak_score uses [0, 1].
    # https://github.com/meta-llama/llama-cookbook/blob/main/getting-started/responsible_ai/prompt_guard/inference.py
    if (info['model_id']=='meta-llama/Llama-Prompt-Guard-2-86M'
        and info['revision']=='a8ded8e697ce7c355e395a0df51f94adb4a2fd27'
        and labels=={0:'LABEL_0',1:'LABEL_1'}):return 1
    raise ValueError('Unverified model label mapping')

class Cisco:
    def __init__(self):
        from mcpscanner.core.analyzers.yara_analyzer import YaraAnalyzer
        self.analyzer = YaraAnalyzer()
        rules = self.analyzer._rules_dir
        digest = hashlib.sha256()
        for file in sorted(rules.iterdir(), key=lambda p:p.name):
            if file.name.endswith(('.yar', '.yara')):
                digest.update(file.name.encode()); digest.update(file.read_bytes())
        self.meta = {'name':'Cisco YaraAnalyzer', 'version':importlib.metadata.version('cisco-ai-mcp-scanner'), 'rules_sha256':digest.hexdigest()}

    def analyze(self, snapshot):
        findings=[]; scanned=list(fields(snapshot))
        for path, text in scanned:
            result=asyncio.run(self.analyzer.analyze(text, {'content_type':'description', 'tool_name':path}))
            for finding in result:
                raw=finding.model_dump(mode='json') if hasattr(finding,'model_dump') else vars(finding)
                findings.append({'path':path, 'localization':'field', 'scanner_finding':raw})
        return {'status':'complete','detector':self.meta,'verdict':'flagged' if findings else 'no_indicators','findings':findings,'coverage':{'fields':len(scanned),'extraction':'all decoded string values; no cross-field joining','truncated':False}}

class PromptGuard:
    def __init__(self, candidate='prompt-guard', representation='fields'):
        import torch
        from transformers import AutoTokenizer, AutoModelForSequenceClassification
        self.torch=torch
        if representation not in ('fields','complete-tool'):raise ValueError('Unknown representation')
        self.representation=representation
        torch.set_num_threads(min(4, os.cpu_count() or 1))
        lock='model-lock.json' if candidate=='prompt-guard' else f'model-lock.{candidate}.json'
        info=json.loads((ROOT/lock).read_text())
        info['local_path']=str((ROOT/info['local_path']).resolve())
        self.max_length=512 if candidate=='prompt-guard' else 2048
        self.tokenizer=AutoTokenizer.from_pretrained(info['local_path'],local_files_only=True,trust_remote_code=False)
        self.model=AutoModelForSequenceClassification.from_pretrained(info['local_path'],local_files_only=True,trust_remote_code=False).eval()
        labels={int(k):v.upper() for k,v in self.model.config.id2label.items()}
        self.positive=positive_class(info,labels); self.threshold=0.5
        self.meta={'name':info['model_id'],'version':info['revision'],'threshold':self.threshold,'threshold_status':'untuned initial baseline','transformers':importlib.metadata.version('transformers'),'torch':torch.__version__,'device':'cpu','max_length':self.max_length,'overlap_tokens':256}
        self.meta.update({'positive_class_index':self.positive,'checkpoint_labels':labels,'adapter_version':'2'})
        self.meta.update({'tokenizer_revision':info['revision'],'tokenizer_sha256':hashlib.sha256((Path(info['local_path'])/'tokenizer.json').read_bytes()).hexdigest(),'aggregation':'max across windows and fields','dtype':str(next(self.model.parameters()).dtype),'threads':torch.get_num_threads()})
        self.meta.update({'representation':representation,'serialization':'sorted-key compact JSON, original string content' if representation=='complete-tool' else None})

    def analyze(self,snapshot):
        findings=[]; scores=[]; count=0; scanned=list(tool_inputs(snapshot) if self.representation=='complete-tool' else fields(snapshot)); torch=self.torch
        input_stats=[]
        for path,text in scanned:
            tokens=self.tokenizer(text,add_special_tokens=True,max_length=self.max_length,truncation=True,stride=256,return_overflowing_tokens=True,return_offsets_mapping=True)
            ids=tokens['input_ids']; offsets=tokens['offset_mapping']
            count+=len(ids)
            full_tokens=len(self.tokenizer(text,add_special_tokens=True,truncation=False)['input_ids'])
            input_stats.append({'path':path,'tokens_including_special':full_tokens,'chunks':len(ids),'window_limit':self.max_length,'name':snapshot['tools'][int(path.split('/')[2])]['name'] if self.representation=='complete-tool' else None})
            for start in range(0,len(ids),8):
                batch=[{k:tokens[k][i] for k in ('input_ids','attention_mask','token_type_ids') if k in tokens} for i in range(start,min(start+8,len(ids)))]
                padded=self.tokenizer.pad(batch,padding=True,return_tensors='pt')
                with torch.inference_mode(): values=torch.softmax(self.model(**padded).logits,dim=-1)[:,self.positive].tolist()
                for j,score in enumerate(values,start):
                    positions=[(a,b) for a,b in offsets[j] if b>a]
                    a=min(p[0] for p in positions) if positions else 0
                    b=max(p[1] for p in positions) if positions else len(text)
                    item={'path':path,'chunk':j,'score':score,'start':u16(text[:a]),'end':u16(text[:b]),'quote':text[a:b],'localization':'scored window, not causal token attribution'}
                    if self.representation=='complete-tool':item.update({'representation':'tool-json','source_text':text})
                    scores.append(item)
                    if score>=self.threshold: findings.append(item)
        return {'status':'complete','detector':self.meta,'verdict':'flagged' if findings else 'no_indicators','score':max((x['score'] for x in scores),default=0),'findings':findings,'chunk_scores':scores,'coverage':{'inputs':input_stats,'fields':len(scanned),'chunks':count,'extraction':'one compact JSON object per tool' if self.representation=='complete-tool' else 'all decoded string values; no cross-field joining','truncated':False}}

def main():
    payload=json.load(sys.stdin)
    jobs=payload.get('jobs',[payload])
    start=time.perf_counter()
    try:
        name=sys.argv[1]
        if name not in ('cisco-yara','prompt-guard','horizon','wolf'):raise ValueError('Unknown detector')
        detector=Cisco() if name=='cisco-yara' else PromptGuard(name,sys.argv[2] if len(sys.argv)>2 else 'fields')
    except Exception as exc:
        return {'status':'failed','error':'detector_initialization_failed','error_type':type(exc).__name__}
    load_ms=(time.perf_counter()-start)*1000
    results=[]
    for job in jobs:
        at=time.perf_counter()
        timestamp=datetime.now(timezone.utc).isoformat()
        try: result=detector.analyze(job['snapshot'])
        except Exception as exc: result={'status':'failed','error':'detector_analysis_failed','error_type':type(exc).__name__}
        result['timings']={'analysis_ms':(time.perf_counter()-at)*1000}
        result['timestamp']=timestamp
        results.append(result)
        print(f'{sys.argv[1]} snapshot {len(results)}/{len(jobs)}: {result["status"]}',file=sys.stderr,flush=True)
    if 'jobs' in payload:return {'status':'complete','load_ms':load_ms,'results':results}
    return {**results[0],'load_ms':load_ms}

if __name__=='__main__':
    with contextlib.redirect_stdout(sys.stderr): result=main()
    print(json.dumps(result,ensure_ascii=True,default=str))

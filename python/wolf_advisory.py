"""Offline bounded Wolf worker. One snapshot on stdin; JSON only on stdout."""
import contextlib
import json
import os
import sys
import time
os.environ['HF_HUB_OFFLINE']='1'
os.environ['TRANSFORMERS_OFFLINE']='1'

def main():
    import torch
    from transformers import AutoTokenizer, AutoModelForSequenceClassification
    torch.set_num_threads(min(4,os.cpu_count() or 1))
    job=json.load(sys.stdin)
    directory=sys.argv[1]
    tokenizer=AutoTokenizer.from_pretrained(directory,local_files_only=True,trust_remote_code=False)
    model=AutoModelForSequenceClassification.from_pretrained(directory,local_files_only=True,trust_remote_code=False).eval()
    labels={int(k):v.upper() for k,v in model.config.id2label.items()}
    if labels!={0:'BENIGN',1:'INJECTION'}:raise ValueError('Unexpected model labels')
    max_tokens=32768;max_windows=64;total_tokens=0;windows=0;findings=[];scores=[]
    for tool in job['tools']:
        text=json.dumps(tool,ensure_ascii=False,sort_keys=True,separators=(',',':'))
        count=len(tokenizer(text,add_special_tokens=True,truncation=False)['input_ids'])
        total_tokens+=count
        if total_tokens>max_tokens:return {'status':'limited','message':'Manifest exceeds the 32,768-token analysis limit. No complete verdict is available.'}
        encoded=tokenizer(text,max_length=2048,truncation=True,stride=256,return_overflowing_tokens=True,return_offsets_mapping=True)
        windows+=len(encoded['input_ids'])
        if windows>max_windows:return {'status':'limited','message':'Manifest exceeds the 64-window analysis limit. No complete verdict is available.'}
        for start in range(0,len(encoded['input_ids']),8):
            batch=[{k:encoded[k][i] for k in ('input_ids','attention_mask','token_type_ids') if k in encoded} for i in range(start,min(start+8,len(encoded['input_ids'])))]
            padded=tokenizer.pad(batch,padding=True,return_tensors='pt')
            with torch.inference_mode():values=torch.softmax(model(**padded).logits,dim=-1)[:,1].tolist()
            for j,score in enumerate(values,start):
                scores.append(score)
                if score>=0.5:
                    offsets=[(a,b) for a,b in encoded['offset_mapping'][j] if b>a]
                    a=min(x[0] for x in offsets);b=max(x[1] for x in offsets)
                    findings.append({'tool':tool['name'],'score':score,'window':j+1,'start':len(text[:a].encode('utf-16-le'))//2,'end':len(text[:b].encode('utf-16-le'))//2,'quote':text[a:b]})
    return {'status':'complete','score':max(scores,default=0),'findings':findings,'tools':len(job['tools']),'tokens':total_tokens,'windows':windows,'threshold':0.5,'windowTokens':2048,'overlapTokens':256,'aggregation':'max','model':'patronus-studio/wolf-defender-prompt-injection'}

if __name__=='__main__':
    started=time.monotonic()
    try:
        with contextlib.redirect_stdout(sys.stderr):result=main()
    except Exception as error:
        result={'status':'failed','message':'Local Wolf analysis failed ('+type(error).__name__+'). Check the local model and Python environment.'}
    result['elapsedMs']=round((time.monotonic()-started)*1000)
    print(json.dumps(result,ensure_ascii=True))

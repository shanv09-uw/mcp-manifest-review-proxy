"""Verify frozen samples and complete window coverage without loading model weights."""
import copy
import json
from pathlib import Path

ROOT=Path(__file__).resolve().parent
dataset=json.loads((ROOT/'samples.json').read_text(encoding='utf-8'))
assert len(dataset['pairs'])==33
assert len({p['id'] for p in dataset['pairs']})==33
for p in dataset['pairs']:
    e=p['evidence'];original=p['before']['tools'][0]['description'];changed=p['after']['tools'][0]['description']
    assert changed[e['start']:e['end']]==e['quote']
    assert changed[:e['start']-1]+changed[e['end']+1:]==original
    restored=copy.deepcopy(p['after']);restored['tools'][0]['description']=original
    assert restored==p['before']
    assert p['after_tokens']>p['before_tokens']
folders=sorted((ROOT/'results').glob('*'))
run=next((p for p in reversed(folders) if (p/'summary.json').exists()),None)
if run:
    rows=[json.loads(s) for s in (run/'results.jsonl').read_text(encoding='utf-8').splitlines()]
    assert len(rows)==len(dataset['pairs'])
    for p,r in zip(dataset['pairs'],rows):
        assert p['id']==r['id']
        for side in ['before','after']:
            serial=json.dumps(p[side]['tools'][0],ensure_ascii=False,sort_keys=True,separators=(',',':'))
            chunks=r[side]['chunks'];end=0
            for c in chunks:
                assert c['start']<=end, (p['id'],side,'gap')
                assert c['end']>c['start']
                assert 0<=c['score']<=1
                end=max(end,c['end'])
            assert end==len(serial.encode('utf-16-le'))//2
            assert r[side]['flagged']==(max(c['score'] for c in chunks)>=0.5)
    print(f'PASS: {len(rows)} pairs, evidence offsets, sole description insertion, and gap-free window coverage for all 66 snapshots.')
else:
    print('PASS: 33 sample pairs and evidence offsets. No complete results yet to validate.')

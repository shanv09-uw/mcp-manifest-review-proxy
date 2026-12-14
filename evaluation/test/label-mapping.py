import importlib.util
from pathlib import Path
spec=importlib.util.spec_from_file_location('adapter',Path(__file__).resolve().parents[1]/'adapters'/'python_detectors.py')
a=importlib.util.module_from_spec(spec);spec.loader.exec_module(a)
info={'model_id':'meta-llama/Llama-Prompt-Guard-2-86M','revision':'a8ded8e697ce7c355e395a0df51f94adb4a2fd27'}
assert a.positive_class(info,{0:'LABEL_0',1:'LABEL_1'})==1
assert a.positive_class(info,{0:'MALICIOUS',1:'BENIGN'})==0
assert a.positive_class({'model_id':'Horizon-Labs/prompt-injection-guard-base'}, {'0':'SAFE','1':'INJECTION'})==1
assert a.positive_class({'model_id':'patronus-studio/wolf-defender-prompt-injection'}, {'0':'BENIGN','1':'INJECTION'})==1
for bad in [dict(info,revision='unknown'),dict(info,model_id='other')]:
    try:a.positive_class(bad,{0:'LABEL_0',1:'LABEL_1'})
    except ValueError:pass
    else:raise AssertionError('Unverified generic labels accepted')
print('Label mapping regression checks passed.')
import json
example={'tools':[{'name':'a','description':'Line one\n😀 "quoted"','inputSchema':{'properties':{},'type':'object'}},{'name':'b','description':'Other tool'}]}
inputs=list(a.tool_inputs(example))
assert len(inputs)==2 and inputs[0][0]=='/tools/0' and inputs[1][0]=='/tools/1'
assert json.loads(inputs[0][1])==example['tools'][0]
assert 'Other tool' not in inputs[0][1]
assert inputs==list(a.tool_inputs({'tools':[dict(reversed(list(example['tools'][0].items()))),example['tools'][1]]}))
assert list(a.tool_inputs({'tools':[]}))==[]
print('Complete-tool serialization and isolation checks passed.')

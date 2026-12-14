import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {existsSync} from 'node:fs';
const python=fileURLToPath(new URL(process.platform==='win32'?'../.venv/Scripts/python.exe':'../.venv/bin/python',import.meta.url));
test('Python adapter preserves decoded text and converts Unicode evidence offsets', {skip:!existsSync(python)},()=>{
 const script=fileURLToPath(new URL('../adapters/python_detectors.py',import.meta.url));
 const code=`import importlib.util; s=importlib.util.spec_from_file_location('adapter',${JSON.stringify(script)}); a=importlib.util.module_from_spec(s); s.loader.exec_module(a); assert a.u16('ðŸ˜€x')==3; assert list(a.fields({'a/b':{'~':'line\\ntext'}}))==[('/a~1b/~0','line\\ntext')]; print('ok')`;
 const r=spawnSync(python,['-c',code],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/ok/);
});

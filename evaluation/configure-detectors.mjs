import {writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const python=fileURLToPath(new URL(process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python',import.meta.url));
const script=fileURLToPath(new URL('adapters/python_detectors.py',import.meta.url));
for(const name of ['cisco-yara','prompt-guard','horizon','wolf']) {
 await writeFile(new URL(`adapter.${name}.local.json`,import.meta.url),JSON.stringify({command:python,args:[script,name],mode:'snapshot',batch:true,version:`${name}-adapter-${name==='prompt-guard'?'v2':'v1'}; actual detector revisions in results`,timeout_ms:600000},null,2)+'\n');
}
console.log('Created local adapter configurations.');
for(const name of ['prompt-guard','horizon','wolf']) {
 await writeFile(new URL(`adapter.${name}.complete-tool.local.json`,import.meta.url),JSON.stringify({command:python,args:[script,name,'complete-tool'],mode:'snapshot',batch:true,version:`${name}-complete-tool-v1; actual revisions in results`,timeout_ms:600000},null,2)+'\n');
}
// Compatibility with the command recorded in the archived held-out report.
await writeFile(new URL('adapter.wolf.heldout.local.json',import.meta.url),JSON.stringify({command:python,args:[script,'wolf','complete-tool'],mode:'snapshot',batch:true,version:'wolf-complete-tool-v1; frozen held-out profile',timeout_ms:600000},null,2)+'\n');

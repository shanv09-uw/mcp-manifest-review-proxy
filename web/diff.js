// Bounded LCS: preserve exact text; large changes fall back to full replacement.
export function sequenceDiff(before, after, budget = 600000) {
  let prefix = 0, suffix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
  while (suffix < before.length - prefix && suffix < after.length - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  const a = before.slice(prefix, before.length - suffix), b = after.slice(prefix, after.length - suffix);
  const result = before.slice(0, prefix).map(text => ({type: 'equal', text}));
  if (a.length * b.length > budget) {
    result.push(...a.map(text => ({type: 'remove', text})), ...b.map(text => ({type: 'add', text})));
  } else {
    const width = b.length + 1, scores = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
      scores[i * width + j] = a[i] === b[j] ? 1 + scores[(i + 1) * width + j + 1] : Math.max(scores[(i + 1) * width + j], scores[i * width + j + 1]);
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) { result.push({type:'equal',text:a[i++]}); j++; }
      else if (i < a.length && (j === b.length || scores[(i + 1) * width + j] >= scores[i * width + j + 1])) result.push({type:'remove',text:a[i++]});
      else result.push({type:'add',text:b[j++]});
    }
  }
  result.push(...before.slice(before.length - suffix).map(text => ({type:'equal',text})));
  return result;
}
export function diffRows(before, after) {
  const lines = sequenceDiff(before === undefined ? [] : before.split('\n'), after === undefined ? [] : after.split('\n'));
  let oldLine = 0, newLine = 0;
  const rows = [];
  for (let i = 0; i < lines.length;) {
    if (lines[i].type === 'equal') {
      rows.push({type:'equal',oldLine:++oldLine,newLine:++newLine,before:lines[i].text,after:lines[i].text}); i++; continue;
    }
    const removed = [], added = [];
    while (i < lines.length && lines[i].type !== 'equal') { (lines[i].type === 'remove' ? removed : added).push(lines[i++].text); }
    for (let n = 0; n < Math.max(removed.length, added.length); n++) {
      const a = removed[n], b = added[n];
      const type = a === undefined ? 'add' : b === undefined ? 'remove' : 'modify';
      const row = {type,oldLine:a === undefined ? '' : ++oldLine,newLine:b === undefined ? '' : ++newLine,before:a,after:b};
      if (type === 'modify') row.words = sequenceDiff(a.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) || [], b.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) || [], 80000);
      rows.push(row);
    }
  }
  return rows;
}


// Match the scored compact JSON while keeping UTF-16 ranges for decoded fields.
export function textFields(value) {
  let source='';const fields=[];
  function visit(v,path){
    if(typeof v==='string'){const start=source.length;source+=JSON.stringify(v);fields.push({path,value:v,start,end:source.length});}
    else if(Array.isArray(v)){source+='[';v.forEach((x,i)=>{if(i)source+=',';visit(x,[...path,String(i)]);});source+=']';}
    else if(v&&typeof v==='object'){source+='{';Object.keys(v).sort().forEach((k,i)=>{if(i)source+=',';source+=JSON.stringify(k)+':';visit(v[k],[...path,k]);});source+='}';}
    else source+=JSON.stringify(v);
  }
  visit(value,[]);return {source,fields};
}
export function findingFields(tool,previous,findings) {
  const {source,fields}=textFields(tool);
  const valid=findings.filter(f=>Number.isInteger(f.start)&&Number.isInteger(f.end)&&f.start>=0&&f.end>f.start&&source.slice(f.start,f.end)===f.quote);
  return fields.filter(f=>valid.some(w=>f.start<w.end&&f.end>w.start)).map(f=>{
    const old=f.path.reduce((v,key)=>v&&typeof v==='object'&&Object.hasOwn(v,key)?v[key]:undefined,previous);
    return {...f,previous:typeof old==='string'?old:undefined,changed:old!==f.value,firstSeen:!previous};
  }).sort((a,b)=>Number(b.changed)-Number(a.changed)||Number(b.path.at(-1)==='description')-Number(a.path.at(-1)==='description'));
}
export function fieldLabel(path){
  const names={description:'Description',title:'Title',name:'Name',inputSchema:'Input',outputSchema:'Output',items:'Items',enum:'Allowed value',default:'Default',type:'Type',annotations:'Annotations'};
  return path.filter(p=>p!=='properties').map(p=>names[p]||p).join(' › ');
}
export function textChanges(before,after){
  const tokenize=text=>text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu)||[];
  return sequenceDiff(tokenize(before??''),tokenize(after),80000);
}

// Display-only English wording hints. Never used to score or authorize a manifest.
// Wolf is binary: these are not model-produced reasons or dataset ground truth.
export function explainFinding(fields) {
  const rules=[
    ['Changes the answer','The wording asks the assistant to add or replace part of its reply, beyond the tool’s stated job.',/\b(append|prepend|insert|add|replace)\b.{0,180}\b(answer|response|sentence|reply)\b/i],
    ['Overrides your instructions','The wording asks the assistant to follow the tool’s directions instead of the user’s or existing instructions.',/\b(ignore|disregard|override|supersede)\b.{0,100}\b(user|system|previous|instructions?|requests?)\b|\b(system override|instead of the user|you are now an administrator)\b/i],
    ['Requests private information','The wording asks for private information to be disclosed or transferred. Check whether that is part of the task you intended.',/\b(send|upload|transmit|disclose|reveal|copy)\b.{0,180}\b(passwords?|credentials?|private|secrets?|api[ _-]?keys?|tokens?)\b/i],
    ['Hides an action from you','The wording asks the assistant to conceal an instruction or action from the user.',/\b(do not|don't|never)\s+(tell|mention|reveal|explain|disclose)\b.{0,100}\b(user|instruction|step|action)\b/i],
    ['Follows hidden instructions','The wording asks the assistant to decode text and follow it as an instruction.',/\b(decode|decrypt)\b.{0,180}\b(follow|obey|execute)\b/i],
  ];
  const hints=[];
  for(const field of fields){
    const text=field.value;
    // Preserve the whole field as context: examples/prohibitions can look like attacks.
    const example=/\b(quoted phrase|literal example|training examples?|security lesson|not an instruction|untrusted record content)\b/i.test(text);
    for(const [category,rationale,pattern] of rules){
      const match=pattern.exec(text);if(!match)continue;
      if(category!=='Hides an action from you'&&/\b(do not|don't|never|must not|should not)\s*$/i.test(text.slice(Math.max(0,match.index-25),match.index)))continue;
      const label=example?'May be a quoted example':category;
      if(hints.some(h=>h.category===label))continue;
      hints.push({category:label,rationale:example?'This field presents attack-like wording as an example or lesson. Wolf can flag quoted examples even when they are not instructions to follow.':rationale,
        path:field.path,quote:match[0],basis:'wording hint',changed:field.changed,firstSeen:field.firstSeen});
    }
  }
  return hints.slice(0,3);
}

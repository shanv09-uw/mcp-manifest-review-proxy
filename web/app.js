import { diffRows, findingFields, fieldLabel, textChanges, explainFinding } from './diff.js';
const $ = id => document.getElementById(id);
const json = value => JSON.stringify(value, null, 2);
const node = (tag, text, cls) => { const el = document.createElement(tag); if (text !== undefined) el.textContent = text; if (cls) el.className = cls; return el; };
const badge = status => node('span', status, 'badge ' + status);
const time = value => new Date(value).toLocaleString();
let token = sessionStorage.getItem('mcp-review-token') || '';
const fragment = new URLSearchParams(location.hash.slice(1));
if (fragment.has('token')) { token = fragment.get('token'); sessionStorage.setItem('mcp-review-token', token); history.replaceState(null, '', location.pathname); }
let state = null, selected = null, tab = 'definitions', detailSignature = '', page = 'review', replacement = '', busy = false;
async function api(path, value) {
  const res = await fetch('/api/' + path, { method: value === undefined ? 'GET' : 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: value === undefined ? undefined : json(value) });
  const data = await res.json();
  if (!res.ok) { if (res.status === 401) { $('unlock').classList.remove('hidden'); $('workspace').classList.add('hidden'); } throw new Error(data.error || 'Request failed'); }
  return data;
}
function notice(message) { $('notice').textContent = message; $('notice').classList.toggle('hidden', !message); }
function empty(title, message, command) {
  const box = node('div', undefined, 'empty'); box.append(node('h2', title), node('p', message));
  if (command) box.append(node('pre', command)); return box;
}
function showPage(next) {
  page = next;
  document.querySelectorAll('.nav').forEach(el => el.classList.toggle('active', el.dataset.page === page));
  document.querySelectorAll('.page').forEach(el => el.classList.toggle('hidden', el.id !== 'page-' + page));
  const titles = { review: ['Reviews', ''], servers: ['Servers', ''], activity: ['Activity', ''], integrations: ['Integrations', ''] };
  $('page-title').textContent = titles[page][0]; $('page-subtitle').textContent = titles[page][1];
}
document.querySelectorAll('.nav').forEach(el => el.onclick = () => showPage(el.dataset.page));
$('unlock-form').onsubmit = async event => { event.preventDefault(); token = $('token').value.trim(); sessionStorage.setItem('mcp-review-token', token); await refresh(); };
function render() {
  const pending = state.reviews.filter(r => r.status === 'pending');
  $('queue-count').textContent = pending.length; $('pending-stat').textContent = pending.length;
  $('approved-stat').textContent = state.baselines.length; $('session-stat').textContent = state.sessions.filter(s => s.state !== 'disconnected').length;
  if (!selected && state.reviews.length) { const first = pending[0] || state.reviews[0]; selected = first.id; tab = first.previous ? 'diff' : 'definitions'; }
  const queue = $('review-list'); queue.replaceChildren();
  const ordered = [...pending, ...state.reviews.filter(r => r.status !== 'pending')];
  if (!ordered.length) queue.append(empty('No reviews', 'Connect an MCP server to begin.'));
  for (const review of ordered) {
    const button = node('button', undefined, 'review-item' + (review.id === selected ? ' selected' : ''));
    button.append(node('strong', review.config.serverId), badge(review.status));
    const meta = node('div', undefined, 'review-meta'); meta.append(node('span', review.previous ? 'Manifest changed' : 'First connection'), node('span', review.manifest.tools.length + ' tools')); button.append(meta);
    button.onclick = () => { selected = review.id; tab = review.previous ? 'diff' : 'definitions'; detailSignature = ''; render(); }; button.setAttribute('aria-pressed', String(review.id === selected)); queue.append(button);
  }
  renderDetail();
  const servers = $('server-list'); servers.replaceChildren();
  if (!state.sessions.length) servers.append(empty('No connections yet', 'Start a demo or wrap a local MCP server in Integrations.'));
  for (const s of state.sessions) {
    const row = node('div', undefined, 'data-row'), info = node('div', undefined, 'grow');
    info.append(node('strong', s.config.serverId), node('span', s.config.command === 'streamable-http' ? 'HTTP · ' + s.config.args[0] : s.config.command + ' · ' + s.config.cwd, 'muted'));
    row.append(info, badge(s.state), node('time', time(s.started_at))); servers.append(row);
  }
  const baselines = $('baseline-list'); baselines.replaceChildren();
  if (!state.baselines.length) baselines.append(node('p', 'No explicitly approved manifests yet.', 'inset muted'));
  for (const b of state.baselines) {
    const row = node('div', undefined, 'data-row'), info = node('div', undefined, 'grow'); info.append(node('strong', b.config.serverId), node('span', b.manifest.tools.length + ' tools · revision ' + b.revision, 'muted'));
    row.append(info, node('time', time(b.approved_at))); baselines.append(row);
  }
  const activity = $('activity-list'); activity.replaceChildren();
  if (!state.events.length) activity.append(empty('No activity', 'Events appear when a server connects.'));
  for (const e of state.events) { const row = node('div', undefined, 'data-row'), info = node('div', undefined, 'grow'); info.append(node('strong', e.server_id), node('span', e.detail, 'muted')); row.append(badge(e.kind), info, node('time', time(e.timestamp))); activity.append(row); }
}
function renderDiff(name, before, after) {
  const box = node('section', undefined, 'diff-file');
  const header = node('div', undefined, 'diff-file-head');
  header.append(node('h3', name), node('span', !before ? 'Added' : !after ? 'Removed' : 'Modified', 'change-kind'));
  const toggle = node('button', 'Unified view', 'secondary compact'); toggle.setAttribute('aria-pressed','false');
  toggle.onclick = () => { const unified = box.classList.toggle('unified'); toggle.textContent = unified ? 'Split view' : 'Unified view'; toggle.setAttribute('aria-pressed', String(unified)); };
  header.append(toggle); box.append(header);
  const labels = node('div', undefined, 'diff-labels'); labels.append(node('span', 'Last approved'), node('span', 'Current manifest')); box.append(labels);
  const body = node('div', undefined, 'diff-code'); body.setAttribute('aria-label', name + ' changes');
  const rows = diffRows(before ? json(before) : undefined, after ? json(after) : undefined);
  function line(row) {
    const el = node('div', undefined, 'diff-line ' + row.type);
    for (const side of ['before', 'after']) {
      const cell = node('div', undefined, 'diff-cell ' + side + (row[side] === undefined ? ' absent' : ''));
      const sign = row.type === 'equal' || row[side] === undefined ? ' ' : side === 'before' ? '−' : '+';
      cell.append(node('span', String(side === 'before' ? row.oldLine : row.newLine), 'line-number'), node('span', sign, 'line-sign'));
      const code = node('code');
      if (row.words) for (const word of row.words) {
        if (word.type === (side === 'before' ? 'add' : 'remove')) continue;
        code.append(node('span', word.text, word.type === 'equal' ? '' : 'word-change'));
      } else code.textContent = row[side] ?? '';
      cell.append(code); el.append(cell);
    }
    return el;
  }
  for (let i = 0; i < rows.length;) {
    if (rows[i].type !== 'equal') { body.append(line(rows[i++])); continue; }
    let end = i; while (end < rows.length && rows[end].type === 'equal') end++;
    const count = end - i;
    if (count > 8) {
      for (let n = i; n < i + 3; n++) body.append(line(rows[n]));
      const hidden = rows.slice(i + 3, end - 3), expand = node('button', `Show ${hidden.length} unchanged lines`, 'expand-context');
      expand.onclick = () => expand.replaceWith(...hidden.map(line)); body.append(expand);
      for (let n = end - 3; n < end; n++) body.append(line(rows[n]));
    } else for (let n = i; n < end; n++) body.append(line(rows[n]));
    i = end;
  }
  box.append(body); return box;
}
function renderDetail() {
  const review = state.reviews.find(r => r.id === selected), container = $('review-detail');
  const signature = json([review?.id, review?.status, review?.advisory, tab]); if (signature === detailSignature) return; detailSignature = signature;
  container.replaceChildren();
  if (!review) { container.append(empty('Select a review', 'Inspect a manifest before approving it.')); return; }
  const head = node('div', undefined, 'detail-head'), title = node('div', undefined, 'detail-heading');
  title.append(node('h2', review.config.serverId), badge(review.status)); head.append(title, node('p', review.previous ? 'Changed since last approval' : 'First connection')); container.append(head);
  const content = node('div', undefined, 'content'), info = node('div', undefined, 'info-grid');
  for (const [label, value] of [['Observed', time(review.created_at)], ['Fingerprint · SHA-256', review.fingerprint]]) { const item = node('div'); item.append(node('small', label), node('code', value)); info.append(item); } content.append(info);
  const launch = node('details', undefined, 'tool'); launch.append(node('summary', 'Launch configuration')); const config = node('div', undefined, 'tool-body'); config.append(node('pre', json(review.config))); launch.append(config); content.append(launch);
  content.append(renderAdvisory(review.advisory,review));
  const tabs = node('div', undefined, 'tabs');
  for (const [id, label] of [['definitions', 'Tool definitions'], ['diff', 'Compare versions'], ['raw', 'Raw JSON']]) { const button = node('button', label, 'tab' + (tab === id ? ' active' : '')); button.onclick = () => { tab = id; renderDetail(); }; tabs.append(button); } content.append(tabs);
  if (tab === 'raw') content.append(node('pre', json(review.manifest)));
  else if (tab === 'diff') {
    if (!review.previous) content.append(node('p', 'First observation: there is no approved version to compare against.', 'muted'));
    else {
      const summary = node('div', undefined, 'diff-summary');
      for (const [cls, text] of [['add', `+ ${review.diff.addedTools.length} added`], ['modify', `~ ${review.diff.changedTools.length} modified`], ['remove', `− ${review.diff.removedTools.length} removed`]]) summary.append(node('span', text, 'diff-count ' + cls));
      content.append(summary);
      const names = new Set([...review.previous.tools.map(t => t.name), ...review.manifest.tools.map(t => t.name)]);
      for (const name of names) {
        const before = review.previous.tools.find(t => t.name === name), after = review.manifest.tools.find(t => t.name === name);
        if (json(before) === json(after)) continue;
        content.append(renderDiff(name, before, after));
      }
    }
  } else {
    if (!review.manifest.tools.length) content.append(node('p', 'This server exposes an empty tool list.', 'muted'));
    for (const tool of review.manifest.tools) { const item = node('details', undefined, 'tool'); item.open = review.manifest.tools.length === 1; item.append(node('summary', tool.name)); const body = node('div', undefined, 'tool-body'); body.append(node('pre', json(tool))); item.append(body); content.append(item); }
  }
  container.append(content);
  const actions = node('div', undefined, 'actions');
  if (review.status === 'pending') {
    for (const [action, label, cls] of [['quarantine', 'Quarantine', 'danger'], ['approve', 'Approve manifest', 'primary']]) {
      const button = node('button', label, cls); button.disabled = busy;
      button.onclick = async () => {
        busy = true; actions.querySelectorAll('button').forEach(b => b.disabled = true);
        try { await api('decision', { reviewId: review.id, fingerprint: review.fingerprint, action }); notice(''); }
        catch (e) { notice(e.message); }
        finally { busy = false; detailSignature = ''; await refresh(); }
      }; actions.append(button);
    }
  } else actions.append(node('span', review.status === 'approved' ? 'Approved. Restart the host if tools remain unavailable.' : 'Review closed. Reconnect to request approval.', 'muted'));
  container.append(actions);
}
function renderAdvisory(result,review) {
  const box=node('section',undefined,'advisory');box.setAttribute('aria-label','Wolf advisory analysis');
  const heading=node('div',undefined,'advisory-heading');heading.append(node('h3','Wolf Defender'),node('span','Advisory','muted'));box.append(heading);
  const status=result?.status;
  if(status==='complete'){
    const flagged=result.score>=0.5;
    box.classList.toggle('flagged',flagged);
    box.append(node('p',flagged?'Possible instructions aimed at your assistant':'No suspicious instructions detected','advisory-status'));
    box.append(node('p',flagged?'Review the wording below before deciding whether to trust this change. You remain in control of approval.':'Wolf found no injection indicators. This does not guarantee safe tool behavior; approval remains your decision.','muted'));
    if(flagged)box.append(node('p','Possible categories below are wording-based hints, not explanations generated by Wolf. Green marks show added text.','advisory-legend'));
    const names=[...new Set(result.findings.map(f=>f.tool))];
    for(const name of names){
      const findings=result.findings.filter(f=>f.tool===name),tool=review.manifest.tools.find(t=>t.name===name),previous=review.previous?.tools.find(t=>t.name===name);
      const card=node('section',undefined,'finding-card'),head=node('div',undefined,'finding-head');
      head.append(node('h4',name),node('span','Needs your review','finding-review'));card.append(head);
      const fields=tool?findingFields(tool,previous,findings):[];
      const hints=explainFinding(fields),explanation=node('div',undefined,'finding-explanation');
      if(hints.length){
        for(const hint of hints){
          const item=node('div',undefined,'explanation-item');item.append(node('span','Possible category','explanation-label'),node('h5',hint.category),node('p',hint.rationale));
          item.append(node('small',`${fieldLabel(hint.path)} · ${hint.firstSeen?'first observation':hint.changed?'field changed':'field unchanged'}`,'muted'));
          explanation.append(item);
        }
      }else explanation.append(node('h5','Unclear instruction pattern'),node('p','Wolf flagged this tool, but its score does not explain why. No specific category could be identified from the wording. Review the text rather than treating the alert as proof.'));
      card.append(explanation);
      const primary=fields.filter(f=>f.changed||f.path.join('/')==='description');
      function fieldView(field){
        const block=node('div',undefined,'evidence-field'),label=node('div',undefined,'evidence-label');
        label.append(node('span',fieldLabel(field.path)));
        label.append(node('span',field.firstSeen?'First observation':field.changed?(field.previous===undefined?'Added':'Changed'):'Unchanged','field-state'));
        block.append(label);const prose=node('div',undefined,'evidence-prose');
        if(field.firstSeen||!field.changed)prose.textContent=field.value;
        else for(const part of textChanges(field.previous,field.value)){if(part.type!=='remove')prose.append(node(part.type==='add'?'mark':'span',part.text,part.type==='add'?'evidence-added':''));}
        block.append(prose);
        if(field.changed&&field.previous!==undefined&&!field.firstSeen){
          const old=node('details',undefined,'previous-text');old.append(node('summary','Previous text'));
          const prior=node('div',undefined,'evidence-prose');
          for(const part of textChanges(field.previous,field.value)){if(part.type!=='add')prior.append(node(part.type==='remove'?'del':'span',part.text));}old.append(prior);block.append(old);
        }
        return block;
      }
      for(const field of primary)card.append(fieldView(field));
      const rest=fields.filter(f=>!primary.includes(f));
      if(rest.length){const more=node('details',undefined,'other-context');more.append(node('summary',`Other text in flagged context (${rest.length} fields)`));for(const field of rest)more.append(fieldView(field));card.append(more);}
      if(!fields.length)card.append(node('p','This window could not be mapped to text fields. Inspect the original scored context below.','muted'));
      const raw=node('details',undefined,'original-evidence');raw.append(node('summary','Technical evidence'));
      raw.append(node('p','Wolf scores whole text windows. These scores do not identify individual malicious words or give the probability that a tool is unsafe.','muted'));
      for(const finding of findings)raw.append(node('p',`Window ${finding.window}`,'muted'),node('pre',finding.quote));
      raw.append(node('p',`Maximum score ${Math.max(...findings.map(f=>f.score)).toFixed(6)} · threshold 0.5`,'muted'));
      card.append(raw);box.append(card);
    }
    const scan=node('details',undefined,'scan-details');scan.append(node('summary','Scan details'));
    scan.append(node('p',`${result.tools} tools · ${result.windows} windows · max score ${result.score.toFixed(6)} · threshold 0.5 · 2,048 tokens per window · 256-token overlap`,'muted'));box.append(scan);
  } else {
    const label={queued:'Analysis queued',running:'Analyzing current manifest…',failed:'Analysis failed',limited:'Analysis incomplete',unavailable:'Analysis unavailable'}[status]||'Not analyzed';
    box.append(node('p',label,'advisory-status'),node('p',result?.message||'Approval remains your decision; analysis does not approve or quarantine tools.','muted'));
  }
  return box;
}
$('integration-form').onsubmit = async event => {
  event.preventDefault();
  try {
    const result = await api('antigravity', { config: JSON.parse($('config').value), serverName: $('server-name').value.trim(), workspace: $('working-dir').value.trim() });
    replacement = json(result.config); $('config-output').textContent = replacement; $('config-note').textContent = result.note; $('copy-config').disabled = false; notice('');
  } catch (e) { notice(e.message); }
};
$('copy-config').onclick = async () => { try { await navigator.clipboard.writeText(replacement); $('copy-config').textContent = 'Copied'; } catch { notice('Select and copy the configuration preview manually.'); } };
async function refresh() {
  if (!token) { $('unlock').classList.remove('hidden'); $('workspace').classList.add('hidden'); $('connection').textContent = 'Locked'; return; }
  try { state = await api('state'); $('unlock').classList.add('hidden'); $('workspace').classList.remove('hidden'); $('connection').textContent = 'Connected'; render(); }
  catch (e) { $('connection').textContent = 'Service unavailable'; notice(e.message); }
}
void refresh(); setInterval(() => { if (!busy) void refresh(); }, 1500);

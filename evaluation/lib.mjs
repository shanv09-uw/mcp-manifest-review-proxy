import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
export const root = fileURLToPath(new URL('.', import.meta.url));
export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
export function fingerprint(manifest) {
  const copy = structuredClone(manifest);
  if (Array.isArray(copy.tools)) copy.tools.sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return createHash('sha256').update(JSON.stringify(canonical(copy))).digest('hex');
}
const escape = s => s.replaceAll('~', '~0').replaceAll('/', '~1');
// Object-level additions/removals are atomic; arrays are compared by index.
export function diff(before, after, path = '') {
  if (JSON.stringify(canonical(before)) === JSON.stringify(canonical(after))) return [];
  if (before && after && typeof before === 'object' && typeof after === 'object' && Array.isArray(before) === Array.isArray(after)) {
    const findings = [];
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const p = `${path}/${escape(k)}`;
      if (!Object.hasOwn(before,k)) findings.push({op:'add',path:p});
      else if (!Object.hasOwn(after,k)) findings.push({op:'remove',path:p});
      else findings.push(...diff(before[k],after[k],p));
    }
    return findings;
  }
  return [{op:'replace',path}];
}
export function at(value, pointer) {
  return pointer.split('/').slice(1).reduce((o,k) => o?.[k.replaceAll('~1','/').replaceAll('~0','~')], value);
}
export function strings(value, path = '') {
  if (typeof value === 'string') return [{path,text:value}];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([k,v]) => strings(v, `${path}/${escape(k)}`));
}
export async function loadDataset() { return JSON.parse(await readFile(new URL('data/pairs.json',import.meta.url),'utf8')); }

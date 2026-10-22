// `$A.<field>` / `$B.<field>` / `$today` / `$uuid` placeholders shared by the HTTP and RPC catalogs.
import { randomUUID } from 'node:crypto';
import { unitVector, EMBEDDING_INDEX } from './fixtures.mjs';

export function materialize(value, users) {
  const text = s => s.replace(/\$vector\.(alpha|bravo)/g, (_, tag) => unitVector(EMBEDDING_INDEX[tag])).replace(/\$(A|B)\.([a-zA-Z]+)/g, (_, who, field) => {
    const u = users[who];
    if (field === 'secret') return `${u.tag}secret${u.nonce}`;
    if (u[field] === undefined) throw new Error(`unknown fixture field ${who}.${field}`);
    return String(u[field]);
  }).replace(/\$today/g, todayIso()).replace(/\$uuid/g, () => randomUUID());
  if (typeof value === 'string') return text(value);
  if (Array.isArray(value)) return value.map(v => materialize(v, users));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, materialize(v, users)]));
  return value;
}

/** The calendar date `$today` resolves to (UTC), shared by the probes and the fixture rows they must find. */
export const todayIso = () => new Date().toISOString().slice(0, 10);

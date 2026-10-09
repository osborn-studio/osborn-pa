// `$A.<field>` / `$B.<field>` / `$today` / `$uuid` placeholders shared by the HTTP and RPC catalogs.
import { randomUUID } from 'node:crypto';

export function materialize(value, users) {
  const text = s => s.replace(/\$(A|B)\.([a-zA-Z]+)/g, (_, who, field) => {
    const u = users[who];
    if (field === 'secret') return `${u.tag}secret${u.nonce}`;
    if (u[field] === undefined) throw new Error(`unknown fixture field ${who}.${field}`);
    return String(u[field]);
  }).replace(/\$today/g, new Date().toISOString().slice(0, 10)).replace(/\$uuid/g, () => randomUUID());
  if (typeof value === 'string') return text(value);
  if (Array.isArray(value)) return value.map(v => materialize(v, users));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, materialize(v, users)]));
  return value;
}

// Stand-in for @notionhq/client: any call is an attempt to reach the owner's Notion and is recorded
// as an external call (the HTTP layer counts it as a leak when it happens under B's request).
import { recordExternal } from '../lib/context.mjs';
const blocked = path => new Proxy(function () {}, {
  get: (_, key) => (typeof key === 'symbol' || key === 'then') ? undefined : blocked(`${path}.${String(key)}`),
  apply: () => { recordExternal('notion', path); return Promise.reject(Object.assign(new Error(`TRUST_BOUNDARY_EXTERNAL_NOTION:${path}`), { code: 'TRUST_BOUNDARY_EXTERNAL_NOTION' })); },
});
export class Client { constructor() { return blocked('notion'); } }
export const APIErrorCode = {}; export const ClientErrorCode = {};
export const isNotionClientError = () => false; export const isFullPage = () => false; export const isFullBlock = () => false;
export function collectPaginatedAPI() { recordExternal('notion', 'collectPaginatedAPI'); return Promise.reject(new Error('TRUST_BOUNDARY_EXTERNAL_NOTION')); }
export function iteratePaginatedAPI() { recordExternal('notion', 'iteratePaginatedAPI'); throw new Error('TRUST_BOUNDARY_EXTERNAL_NOTION'); }

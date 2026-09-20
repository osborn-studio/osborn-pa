const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const SOURCE_IDS = ['wechat', 'xiaohongshu', 'xiaoyuzhou'];
export const MAX_SOURCE_CAP_FEN = 10000; // CNY 100 per source / UTC month.
export const validProvider = value => typeof value === 'string' && !/\s/.test(value) && /^[a-z][a-z0-9_-]{0,63}$/.test(value);
export const validPrincipal = value => typeof value === 'string' && value.length === 36 && UUID.test(value);
const canonical = value => validPrincipal(value) ? value.toLowerCase() : null;

export function knowledgeSourceSettingsEnabled(userId) {
  const mode = process.env.KNOWLEDGE_SOURCE_SETTINGS;
  if (!['owner', 'allowlist'].includes(mode)) return false;
  if (userId === undefined) return true; // Shell only; all private paths recheck identity.
  const id = canonical(userId);
  if (!id) return false;
  if (mode === 'owner') return id === canonical(process.env.OWNER_USER_ID);
  return (process.env.KNOWLEDGE_SOURCE_SETTINGS_ALLOWLIST || '').split(',').some(v => canonical(v.trim()) === id);
}

// Operator-supplied stable IDs only. No vendor defaults, URLs or credentials.
export function configuredSourceProviders() {
  const empty = Object.fromEntries(SOURCE_IDS.map(source => [source, []]));
  try {
    const raw = process.env.KNOWLEDGE_SOURCE_PROVIDERS || '{}';
    if (raw.length > 4096) return empty;
    const config = JSON.parse(raw);
    if (!config || typeof config !== 'object' || Array.isArray(config)
      || Object.keys(config).some(key => !SOURCE_IDS.includes(key))) return empty;
    for (const source of SOURCE_IDS) {
      const ids = config[source] ?? [];
      if (!Array.isArray(ids) || ids.length > 8 || ids.some(id => !validProvider(id))) return Object.fromEntries(SOURCE_IDS.map(source => [source, []]));
      empty[source] = [...new Set(ids)];
    }
    return empty;
  } catch { return Object.fromEntries(SOURCE_IDS.map(source => [source, []])); }
}

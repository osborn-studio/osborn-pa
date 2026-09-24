const LOCAL_REDIRECT_ORIGIN = 'https://osborn-pa.invalid';

export function safeNextPath(value, fallback = '/') {
  if (typeof value !== 'string' || value.length === 0) return fallback;
  if (!value.startsWith('/') || value.startsWith('//')) return fallback;
  if (value.includes('\\') || /[\u0000-\u001f\u007f]/.test(value)) return fallback;

  try {
    const parsed = new URL(value, LOCAL_REDIRECT_ORIGIN);
    if (parsed.origin !== LOCAL_REDIRECT_ORIGIN) return fallback;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

export function authCallbackUrl(origin, next = '/') {
  const safeOrigin = new URL(origin).origin;
  const safeNext = safeNextPath(next, '/');
  return `${safeOrigin}/auth/callback?next=${encodeURIComponent(safeNext)}`;
}

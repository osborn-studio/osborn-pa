// Fail before test collection if inherited configuration points at a remote DB.
// Never print connection strings, keys or host names in failure messages.
export function assertLocalTestEnvironment(env = process.env) {
  const local = host => ['localhost', '127.0.0.1', '[::1]', '::1'].includes(host);
  const hostsLocal = value => value.split(',').every(host => local(host) || host.startsWith('/'));
  for (const key of ['SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL', 'DATABASE_URL', 'DIRECT_URL',
    'POSTGRES_URL', 'POSTGRES_URL_NON_POOLING', 'POSTGRES_PRISMA_URL', 'SUPABASE_DB_URL']) {
    if (!env[key]) continue;
    let url;
    try { url = new URL(env[key]); } catch { throw Error(`TEST_DATABASE_CONFIG_INVALID:${key}`); }
    if (!local(url.hostname) || ['host', 'hostaddr'].some(k => url.searchParams.getAll(k).some(v => !hostsLocal(v)))
        || url.searchParams.has('service') || url.searchParams.has('servicefile')) {
      throw Error(`TEST_DATABASE_MUST_BE_LOCAL:${key}`);
    }
  }
  for (const key of ['PGHOST', 'PGHOSTADDR']) {
    if (env[key] && !hostsLocal(env[key])) throw Error(`TEST_DATABASE_MUST_BE_LOCAL:${key}`);
  }
  for (const key of ['PGSERVICE', 'PGSERVICEFILE']) {
    if (env[key]) throw Error(`TEST_DATABASE_CONFIG_INDIRECTION_FORBIDDEN:${key}`);
  }
}

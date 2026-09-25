import { it, expect } from 'vitest';
import { assertLocalTestEnvironment } from '../scripts/test-environment.mjs';
it('rejects inherited remote database endpoints before tests', () => {
  for (const key of ['SUPABASE_URL','NEXT_PUBLIC_SUPABASE_URL','DATABASE_URL','DIRECT_URL','POSTGRES_URL']) {
    expect(() => assertLocalTestEnvironment({ [key]:'postgres://secret@remote.invalid/db' })).toThrow(`TEST_DATABASE_MUST_BE_LOCAL:${key}`);
  }
  expect(() => assertLocalTestEnvironment({PGHOST:'remote.invalid'})).toThrow('TEST_DATABASE_MUST_BE_LOCAL');
  expect(() => assertLocalTestEnvironment({ DATABASE_URL:'postgres://localhost/db', SUPABASE_URL:'http://127.0.0.1:54321', PGHOST:'/tmp/synthetic' })).not.toThrow();
});

it('rejects libpq indirect and multi-host remote targets', () => {
  for (const env of [{DATABASE_URL:'postgres://localhost/db?host=remote.invalid'},
    {DATABASE_URL:'postgres://localhost/db?hostaddr=192.0.2.1'},
    {PGHOST:'/tmp/local,remote.invalid'}, {PGHOSTADDR:'192.0.2.1'}, {PGSERVICE:'production'},
    {DATABASE_URL:'postgres://localhost/db?service=production'}]) {
    expect(() => assertLocalTestEnvironment(env)).toThrow();
  }
});

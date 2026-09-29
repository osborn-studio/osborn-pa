// Unit tests never read or write a database: seed configuration, usage writes discarded
// (so existing Supabase RPC mocks are not consumed by telemetry).
import { __setConfigLoaderForTests } from '../../app/api/lib/llm/config.js';
import { __setUsageSinkForTests } from '../../app/api/lib/llm/usage.js';
import { SEED } from '../../app/api/lib/llm/seed.js';
__setConfigLoaderForTests(async () => ({ version: 1, config: structuredClone(SEED) }));
__setUsageSinkForTests(async () => {}, () => {});

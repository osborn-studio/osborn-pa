// Unit tests never read or write a database: seed configuration, usage writes and principal
// observations discarded (so existing Supabase RPC mocks are not consumed by telemetry), and spend
// admission admits everything (llm-spend-admission.test.js installs strict doubles where the policy
// itself is under test).
// principal-observation.test.js and resolve-user.test.js install their own sinks where the write
// itself is under test.
import { __setConfigLoaderForTests } from '../../app/api/lib/llm/config.js';
import { __setUsageSinkForTests } from '../../app/api/lib/llm/usage.js';
import { __setPrincipalObservationForTests } from '../../app/api/lib/auth/principal-observation.js';
import { SEED } from '../../app/api/lib/llm/seed.js';
import { __setSpendGateForTests } from '../../app/api/lib/llm/admission.js';
import { unlimitedSpendGate } from './spend-double.js';
__setConfigLoaderForTests(async () => ({ version: 1, config: structuredClone(SEED) }));
__setUsageSinkForTests(async () => {}, () => {});
__setPrincipalObservationForTests({ sink: async () => {}, schedule: () => {} });
__setSpendGateForTests(unlimitedSpendGate());

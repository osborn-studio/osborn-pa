import { createSourcePolicyHandler } from '../../lib/knowledge/source-policy-api.js';
export const runtime = 'nodejs';
export const GET = createSourcePolicyHandler('GET');
export const PUT = createSourcePolicyHandler('PUT');

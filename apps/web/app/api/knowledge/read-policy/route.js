import { createReadPolicyHandler } from '../../lib/knowledge/read-policy-api.js';
export const runtime = 'nodejs';
export const GET = createReadPolicyHandler('GET');
export const PUT = createReadPolicyHandler('PUT');

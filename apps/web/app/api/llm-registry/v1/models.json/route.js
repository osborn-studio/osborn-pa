import { registry } from '../../../lib/llm/registry-route.js';
export const dynamic = 'force-dynamic';
export const GET = request => registry.GET(request, { document: 'models' });
export const OPTIONS = registry.OPTIONS;

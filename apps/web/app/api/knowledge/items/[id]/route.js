import { readKnowledge } from '../../../lib/knowledge/reader-read-api.js';
export const runtime='nodejs';
export async function GET(request,{params}) { return readKnowledge(request,(await params).id); }

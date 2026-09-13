import { createReaderCommandHandler } from '../../../../lib/knowledge/reader-api.js';
export const runtime='nodejs';
const handle=createReaderCommandHandler('reading');
export async function PUT(request,{params}) { return handle(request,(await params).id); }

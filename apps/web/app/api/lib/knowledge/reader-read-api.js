import { resolveAuthorizedUser } from '../auth/resolve-user.js';
import { getServiceSupabase } from './supabase.js';
import { createReaderQueries } from './reader-queries.js';
import { knowledgeReaderEnabled,isUUID,readerError,readerResponse } from './reader-api.js';

export async function readKnowledge(request,itemId) {
  if(!(await knowledgeReaderEnabled())) return readerError('NOT_FOUND',404);
  try {
    const {userId}=await resolveAuthorizedUser(request);
    if(!userId) return readerError('UNAUTHORIZED',401);
    if(!(await knowledgeReaderEnabled(userId))) return readerError('NOT_FOUND',404);
    const queries=createReaderQueries(getServiceSupabase(),userId);
    if(itemId!==undefined) {
      if(!isUUID(itemId)) return readerError('NOT_FOUND',404);
      const data=await queries.item(itemId);
      return data?readerResponse(data):readerError('NOT_FOUND',404);
    }
    const params=new URL(request.url).searchParams;
    if(params.has('scope')&&params.get('scope')!=='collection') return readerError('INVALID_SCOPE',400);
    return readerResponse(await queries.list({cursor:params.get('cursor'),limit:params.has('limit')?Number(params.get('limit')):30,date:params.get('date')}));
  } catch(error) {
    if(['CURSOR_EXPIRED','INVALID_LIMIT','INVALID_DATE'].includes(error.message)) return readerError(error.message,400);
    return readerError('TEMPORARILY_UNAVAILABLE',503);
  }
}

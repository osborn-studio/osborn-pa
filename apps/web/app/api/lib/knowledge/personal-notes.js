import {resolveAuthorizedUser} from '../auth/resolve-user.js';
import {getServiceSupabase} from './supabase.js';
import {isUUID,readBoundedJson,readerResponse} from './reader-api.js';
const validText=s=>typeof s==='string'&&!/[\u0000\uD800-\uDFFF]/u.test(s);
export function validNote(v){
 return !!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===5&&isUUID(v.event_id)
  &&Number.isSafeInteger(v.expected_revision)&&v.expected_revision>=0&&v.expected_revision<1e15
  &&validText(v.note)&&v.note.length<=4000&&['unrated','useful','not_useful','verify'].includes(v.judgment)
  &&Array.isArray(v.keywords)&&v.keywords.length<=12&&new Set(v.keywords).size===v.keywords.length
  &&v.keywords.every(w=>validText(w)&&w.length>0&&w.length<=40&&w.trim()===w);
}
export function createPersonalHandler({authenticate=r=>resolveAuthorizedUser(r,{integrationToken:null}),database=getServiceSupabase}={}){
 return async request=>{
  const error=(code,status)=>readerResponse({ok:false,code},status);
  try{
   const identity=await authenticate(request);
   if(!isUUID(identity.userId)||identity.source!=='session')return error('SESSION_REQUIRED',401);
   if(request.headers.get('sec-fetch-site')==='cross-site'||request.method==='PUT'&&request.headers.get('origin')!==new URL(request.url).origin)return error('ORIGIN_REJECTED',403);
   const id=new URL(request.url).searchParams.get('id');
   if(!isUUID(id))return error('NOT_FOUND',404);
   let command=null;
   if(request.method==='PUT'){
    try{command=await readBoundedJson(request,32768);}catch{return error('INVALID_COMMAND',400);}
    if(!validNote(command))return error('INVALID_COMMAND',400);
   }else if(request.method!=='GET')return error('METHOD_NOT_ALLOWED',405);
   const {data,error:failure}=await database().rpc('article_personal_access',{p_user:identity.userId,p_saved:id,p_command:command});
   if(failure){
    if(failure.message==='NOT_FOUND')return error('NOT_FOUND',404);
    if(['VERSION_CONFLICT','IDEMPOTENCY_CONFLICT'].includes(failure.message))return error(failure.message,409);
    if(failure.message==='INVALID_COMMAND')return error('INVALID_COMMAND',400);
    return error('NOTES_UNAVAILABLE',503);
   }
   const response=readerResponse(data);response.headers.set('Vary','Cookie, Authorization');return response;
  }catch{return error('NOTES_UNAVAILABLE',503);}
 };
}

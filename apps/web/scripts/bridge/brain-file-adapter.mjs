// Brain-owned adapter boundary: pass an already initialized S2 FeedbackConsumer.
// PA never opens Brain's database. This can run in Brain's existing host process
// or an operator-controlled maintenance invocation, on the same cloud server.
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {parseStrict,canonicalize,fail} from '../../app/api/lib/bridge/json.js';
import {validate} from '../../app/api/lib/bridge/contracts.js';
export async function consumeFeedbackFile(consumer,inputPath,receiptPath,{scope}) {
  validate('Scope',scope);
  const handle=await fs.open(inputPath,constants.O_RDONLY|constants.O_NOFOLLOW);
  let transfer;
  try{
    const stat=await handle.stat();if(!stat.isFile()||stat.nlink!==1||stat.size>2*1024*1024)fail('input_limit');
    const bytes=Buffer.alloc(stat.size+1),r=await handle.read(bytes,0,bytes.length,0);if(r.bytesRead!==stat.size)fail('input_limit');transfer=parseStrict(bytes.subarray(0,r.bytesRead));
  }finally{await handle.close();}
  if(transfer.schema_name!=='pa-feedback-transfer'||transfer.schema_version!=='1.0'||canonicalize(transfer.owner_scope)!==canonicalize(scope)||!Array.isArray(transfer.events)||transfer.events.length>128)fail('invalid_schema');
  for(const event of transfer.events){validate('FeedbackEnvelope',event);if(canonicalize(event.owner_scope)!==canonicalize(scope))fail('scope_denied');}
  const result=consumer.consumeBatch(transfer.events); // S2 commits each event before returning its receipt.
  // If publication fails after commit, retrying the immutable input yields duplicate receipts.
  const out=await fs.open(receiptPath,'wx',0o600);
  try{await out.writeFile(canonicalize(result));await out.sync();}finally{await out.close();}
  return result;
}

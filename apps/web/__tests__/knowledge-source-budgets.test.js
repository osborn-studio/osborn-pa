import { describe, it, expect, vi } from 'vitest';
import { createSourceBudgetWorker } from '../app/api/lib/knowledge/source-budgets.js';
const user = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
describe('worker budget adapter', () => {
  it('uses only the budget RPCs and returns the one-shot start result', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { call_authorized: true }, error: null });
    const worker = createSourceBudgetWorker({ rpc });
    await worker.reserve({ userId:user, id, source:'wechat', provider:'operator-test', operation:'ocr', amount:100 });
    expect(rpc).toHaveBeenLastCalledWith('knowledge_source_budget_reserve', { p_user:user,p_id:id,p_source:'wechat',p_provider:'operator-test',p_operation:'ocr',p_amount:100 });
    expect(await worker.start({ userId:user,id })).toEqual({ call_authorized:true });
  });
  it('does not retry start or release an ambiguous result', async () => {
    const rpc = vi.fn().mockRejectedValue(new Error('network'));
    await expect(createSourceBudgetWorker({ rpc }).start({userId:user,id})).rejects.toThrow('network');
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it('bounds input and exposes only bounded known database errors', async () => {
    const rpc = vi.fn().mockResolvedValue({error:{message:'START_ALREADY_RECORDED'}});
    const w = createSourceBudgetWorker({rpc});
    await expect(w.start({userId:user,id})).rejects.toThrow('START_ALREADY_RECORDED');
    await expect(w.reserve({userId:user,id,source:'wechat',provider:'test',operation:'ocr',amount:1.2})).rejects.toThrow('INVALID_BUDGET');
    rpc.mockResolvedValue({error:{message:'secret provider credential'}});
    await expect(w.start({userId:user,id})).rejects.toThrow('BUDGET_UNAVAILABLE');
  });
});

it('settles only bounded terminal evidence and supports explicit no-charge release',async()=>{
  const rpc=vi.fn().mockResolvedValue({data:{state:'settled'},error:null});const worker=createSourceBudgetWorker({rpc});
  for(const patch of [{actual:-1},{actual:1.2},{actual:1000000001},{outcome:'unknown'},{evidence:''},{evidence:'x'.repeat(161)},{evidence:'receipt\n'}]) {
    await expect(worker.settle({userId:user,id,actual:40,outcome:'charged',evidence:'invoice:40',...patch})).rejects.toThrow('INVALID_BUDGET');
  }
  expect(rpc).not.toHaveBeenCalled();
  await worker.settle({userId:user,id,actual:40,outcome:'charged',evidence:'invoice:40'});
  expect(rpc).toHaveBeenLastCalledWith('knowledge_source_budget_settle',{p_user:user,p_id:id,p_actual:40,p_outcome:'charged',p_evidence:'invoice:40'});
  await worker.release({userId:user,id,evidence:'terminal:no-charge'});
  expect(rpc).toHaveBeenLastCalledWith('knowledge_source_budget_release',{p_user:user,p_id:id,p_evidence:'terminal:no-charge'});
});

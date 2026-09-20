import { describe, it, expect } from 'vitest';
import { yuanToFen, fenToYuan } from '../components/knowledge/source-money.js';
describe('CNY decimal boundary', () => {
  it.each([['0.01',1],['20.50',2050],['20.5',2050],['100',10000],['0',0],['',null]])('%s converts exactly', (input,fen) => expect(yuanToFen(input)).toBe(fen));
  it.each(['-1','0.001','1e2','NaN','Infinity',' 1','1 ','01.00','100.01','.50','1.','1\n'])('rejects %s', input => expect(() => yuanToFen(input)).toThrow('INVALID_AMOUNT'));
  it('formats ledger values without floating point rounding', () => { expect(fenToYuan(1)).toBe('0.01'); expect(fenToYuan(2050)).toBe('20.50'); expect(fenToYuan(null)).toBe(''); });
});

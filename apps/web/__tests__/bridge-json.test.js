import { describe, it, expect } from 'vitest';
import { canonicalize, parseStrict, digest } from '../app/api/lib/bridge/json.js';
describe('pa-jcs/1.0', () => {
  it('orders UTF16 keys and preserves Unicode and ECMAScript primitives', () => {
    expect(canonicalize(parseStrict('{"z":-0,"a":[4.50,2e-3,"€\\n"]}'))).toBe('{"a":[4.5,0.002,"€\\n"],"z":0}');
    expect(digest({ b: 2, a: 1 })).toBe(digest({ a: 1, b: 2 }));
    expect(canonicalize({ '\ufb33': 1, '😀': 2, '€': 3 })).toBe('{"€":3,"😀":2,"דּ":1}');
  });
  it.each(['{"a":1,"\\u0061":2}', '{"a":{"b":1,"b":2}}','NaN','1e999','9007199254740993','"\\udead"','[1,]','{"a":1,}','{}{}'])('rejects %s', s => expect(() => parseStrict(s)).toThrow());
  it('rejects invalid utf8 and depth', () => {
    expect(() => parseStrict(Buffer.from([0xff]))).toThrow();
    expect(() => parseStrict('['.repeat(40) + '0' + ']'.repeat(40))).toThrow();
  });
});

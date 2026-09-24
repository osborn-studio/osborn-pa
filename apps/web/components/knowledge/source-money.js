// Use decimal strings at the UI boundary; the ledger stores integer CNY fen.
export function yuanToFen(value, maxFen = 10000) {
  if (value === '') return null;
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,7})(\.[0-9]{1,2})?$/.test(value)) throw new Error('INVALID_AMOUNT');
  const [whole, fraction = ''] = value.split('.');
  const fen = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(fen) || fen > maxFen) throw new Error('INVALID_AMOUNT');
  return fen;
}

export function fenToYuan(fen) {
  if (fen == null) return '';
  if (!Number.isSafeInteger(fen) || fen < 0) throw new Error('INVALID_AMOUNT');
  return `${Math.floor(fen / 100)}.${String(fen % 100).padStart(2, '0')}`;
}

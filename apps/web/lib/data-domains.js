// Shared input and historical aggregation domain. Never coerce missing data to 0.
export const isEnergyValue = value => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 10;
export function summarizeEnergySamples(values) {
  const valid = values.filter(isEnergyValue);
  return { mean: valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null, valid: valid.length, invalid: values.length - valid.length };
}

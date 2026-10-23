// app/api/lib/agent-gateway/validate.js
// Input validation with the ajv already in the repo (draft-07 keywords, no format plugins: formats are patterns). Schemas are
// compiled once; defaults are applied to a clone; messages name the offending path and rule, never the caller's value.
import Ajv from 'ajv';

const ajv = new Ajv({ allErrors: false, strict: true, useDefaults: true, allowUnionTypes: true, coerceTypes: false, removeAdditional: false });
const compiled = new WeakMap();

function validatorFor(schema) {
  let validate = compiled.get(schema);
  if (!validate) { validate = ajv.compile(schema); compiled.set(schema, validate); }
  return validate;
}

/** Compile a schema ahead of time (the registry does, so a bad schema fails at import, not on a request). */
export function assertSchema(schema) { validatorFor(schema); return schema; }

function describe(error, hints) {
  if (error.keyword === 'additionalProperties') {
    const key = error.params?.additionalProperty;
    if (hints && Object.hasOwn(hints, key)) return hints[key];
    return 'unknown parameter';
  }
  const where = error.instancePath ? error.instancePath.slice(1).replaceAll('/', '.') : 'input';
  if (error.keyword === 'required') return `missing required parameter ${error.params?.missingProperty}`;
  return `${where} ${error.message}`.slice(0, 200);
}

/**
 * @returns {{ ok: true, value: object } | { ok: false, message: string }}
 */
export function validateInput(schema, args, hints) {
  if (args === undefined || args === null) args = {};
  if (typeof args !== 'object' || Array.isArray(args)) return { ok: false, message: 'arguments must be an object' };
  let value;
  try { value = structuredClone(args); } catch { return { ok: false, message: 'arguments must be plain JSON' }; }
  const validate = validatorFor(schema);
  if (!validate(value)) return { ok: false, message: describe(validate.errors[0], hints) };
  return { ok: true, value };
}

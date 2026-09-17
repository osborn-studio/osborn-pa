// Validate the service-role RPC boundary before exposing any receipt as success.
// A failure here can follow a commit: callers must reconcile with the same ID.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export function validateOperationResult(result, key, expectedRevision) {
  if (!object(result) || typeof result.replayed !== 'boolean' ||
      !['applied', 'state_conflict', 'operation_conflict'].includes(result.outcome)) {
    throw new Error('Invalid operation result');
  }
  if (result.outcome !== 'applied') {
    if (result.state !== null || (result.outcome === 'operation_conflict' && result.replayed)) {
      throw new Error('Invalid conflict result');
    }
    return result;
  }
  const state = result.state;
  if (!object(state) || state.key !== key || !Object.hasOwn(state, 'value') || state.value === undefined || state.value === null ||
      typeof state.updated_at !== 'string' || !Number.isFinite(Date.parse(state.updated_at)) ||
      typeof state.state_revision !== 'string' || state.state_revision.length !== 36 ||
      !UUID.test(state.state_revision) || state.state_revision === expectedRevision) {
    throw new Error('Invalid operation state');
  }
  return result;
}

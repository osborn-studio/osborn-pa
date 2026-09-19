// Accept only the fixed, bound rejection. Never expose error bodies to UI/logs.
export function isAppStateUpgradeRequired(status, body) {
  return status === 409 && body !== null && typeof body === 'object' && !Array.isArray(body)
    && Object.keys(body).length === 2 && Object.hasOwn(body, 'error')
    && Object.hasOwn(body, 'required_protocol') && body.error === 'upgrade_required'
    && body.required_protocol === 'cas-v2';
}

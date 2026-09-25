// Empty queues and failed batches must not become a tight database polling loop.
// Lease heartbeats remain separate and retain their existing expiry guarantees.
export function createWorkerPacing({ random = Math.random } = {}) {
  let streak = 0;
  return summary => {
    if (summary?.claimed > 0 && summary.failed === 0 && !(summary.retried > 0)) streak = 0;
    else streak = Math.min(streak + 1, 6);
    const base = Math.min(240000, 5000 * 2 ** streak);
    return Math.round(base * (1 + 0.25 * random()));
  };
}

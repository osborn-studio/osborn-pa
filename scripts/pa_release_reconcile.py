"""Small, testable release reconciliation primitives. No credentials or I/O."""
import re


def backend_pid(output):
    if isinstance(output, bytes):
        output = output.decode('utf-8', errors='replace')
    match = re.search(r'^PA_RELEASE_PID:([1-9][0-9]*)$', output or '', re.M)
    return int(match[1]) if match else None


def classify_history(observed, baseline, target, *, settled):
    if not settled or observed is None:
        return 'unknown_requires_reconciliation'
    if observed == target:
        return 'committed'
    if observed == baseline:
        return 'not_applied'
    return 'history_diverged'

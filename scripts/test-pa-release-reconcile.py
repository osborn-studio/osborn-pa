#!/usr/bin/env python3
"""No network: timeout and outcome classification must fail closed."""
import unittest
from pa_release_reconcile import backend_pid, classify_history


class ReconciliationTests(unittest.TestCase):
    def test_marker_handles_timeout_bytes(self):
        self.assertEqual(backend_pid(b'PA_RELEASE_PID:1234\n'),1234)
        self.assertEqual(backend_pid('PA_RELEASE_PID:4321\n'),4321)
        self.assertIsNone(backend_pid(None))
        self.assertIsNone(backend_pid('PA_RELEASE_PID:wrong\n'))

    def test_timeout_backend_alive_never_reports_not_applied(self):
        self.assertEqual(classify_history(['1'],['1'],['1','2'],settled=False),'unknown_requires_reconciliation')

    def test_timeout_backend_gone_reconciles_commit(self):
        self.assertEqual(classify_history(['1','2'],['1'],['1','2'],settled=True),'committed')

    def test_nonzero_exit_with_settled_rollback(self):
        self.assertEqual(classify_history(['1'],['1'],['1','2'],settled=True),'not_applied')

    def test_diverged_history_is_not_success(self):
        self.assertEqual(classify_history(['1','3'],['1'],['1','2'],settled=True),'history_diverged')

    def test_unreadable_history_stays_unknown(self):
        self.assertEqual(classify_history(None,['1'],['1','2'],settled=True),'unknown_requires_reconciliation')


if __name__=='__main__':unittest.main()

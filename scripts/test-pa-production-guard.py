import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path
from pa_production_guard import production_operation, production_popen, main

class GuardTests(unittest.TestCase):
    def test_hold_fails_before_work_and_preserves_hold(self):
        with tempfile.TemporaryDirectory() as d:
            (Path(d)/'HOLD').write_text('incident')
            with self.assertRaisesRegex(RuntimeError,'ON_HOLD'):
                with production_operation('synthetic', directory=d):
                    self.fail('must not enter production operation')
            self.assertTrue((Path(d)/'HOLD').exists())

    def test_hold_can_be_placed_while_operation_is_busy(self):
        with tempfile.TemporaryDirectory() as d:
            with production_operation('synthetic', directory=d):
                with patch('pa_production_guard.state_directory', return_value=Path(d)), patch('sys.argv', ['guard', 'hold', '--project', 'synthetic']):
                    main()
            with self.assertRaisesRegex(RuntimeError,'ON_HOLD'):
                with production_operation('synthetic', directory=d): pass

    def test_child_retains_lock_after_parent_context_exits(self):
        with tempfile.TemporaryDirectory() as d:
            with production_operation('synthetic', directory=d):
                child = production_popen([sys.executable, '-c', 'import sys; sys.stdin.read()'], stdin=subprocess.PIPE)
            try:
                with self.assertRaisesRegex(RuntimeError,'BUSY'):
                    with production_operation('synthetic', directory=d): pass
            finally:
                child.stdin.close(); child.wait(timeout=5)
            with production_operation('synthetic', directory=d): pass

    def test_other_process_cannot_enter_same_project(self):
        with tempfile.TemporaryDirectory() as d:
            code = "from pa_production_guard import production_operation; import sys; c=production_operation('synthetic',directory=sys.argv[1]); c.__enter__()"
            with production_operation('synthetic', directory=d):
                result = subprocess.run([sys.executable, '-c', code, d],
                    cwd=Path(__file__).resolve().parent, capture_output=True, text=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('PRODUCTION_OPERATION_BUSY', result.stderr)
            result = subprocess.run([sys.executable, '-c', code, d],
                cwd=Path(__file__).resolve().parent, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0)

    def test_exclusive_lock_and_recovery_after_exception(self):
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaisesRegex(ValueError,'synthetic'):
                with production_operation('synthetic', directory=d):
                    with self.assertRaisesRegex(RuntimeError,'BUSY'):
                        with production_operation('synthetic', directory=d):
                            self.fail('overlapping operation')
                    raise ValueError('synthetic')
            with production_operation('synthetic', directory=d):
                pass

if __name__ == '__main__': unittest.main()

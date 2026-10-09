import importlib.util
import http.client
import io
import urllib.error
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
import uuid
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('materializer', Path(__file__).with_name('knowledge-materialize.py'))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

class MaterializerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = str(Path(self.temp.name).resolve())
        self.user, self.device, self.item = (str(uuid.uuid4()) for _ in range(3))
        self.binding = {'user_id': self.user, 'device_id': self.device, 'project': 'https://project.example'}
        self.document = '---\ncanonical_id: "固定身份"\n---\n\n正文\r\n秘密 SENTINEL\n'
        self.snapshot = {'version': 'canonical-markdown-v1', 'user_id': self.user, 'capture_epoch': 1,
                         'item_id': self.item, 'canonical_id': str(uuid.uuid4()), 'revision_id': str(uuid.uuid4()),
                         'row_version': 2, 'canonical_path': '00-inbox/中文.md', 'markdown': self.document,
                         'document_hash': m.digest(self.document.encode()), 'snapshot_token': 'a' * 64, 'extraction_state': 'complete'}
        self.calls = []
        self.fail_ack = False

    def rpc(self, name, args):
        self.calls.append((name, args))
        self.assertEqual(args['p_user'], self.user)
        self.assertEqual(args['p_epoch'], 1)
        if name.endswith('_list') or name.endswith('_list_pending'):
            return [] if args['p_after'] else [self.item]
        if name.endswith('_snapshot'):
            return self.snapshot
        if name.endswith('_ack'):
            self.assertEqual((Path(self.root) / self.snapshot['canonical_path']).read_bytes(), self.document.encode())
            if self.fail_ack:
                raise m.MaterializationError('MATERIALIZATION_RPC_FAILED')
            return {'status': 'verified_at_ack', 'device_id': self.device, 'revision_id': self.snapshot['revision_id']}
        self.fail('Unknown RPC')

    def run_batch(self, **kwargs):
        return m.run_batch(self.rpc, self.root, self.user, 1, self.device, 'https://project.example', **kwargs)

    def test_surrogate_path_is_a_typed_refusal(self):
        with self.assertRaisesRegex(m.MaterializationError, '^PATH_INVALID$'):
            m.parts_for('00-inbox/\ud800.md')

    def test_maximum_segment_can_be_published(self):
        self.snapshot['canonical_path'] = '00-inbox/' + 'x' * 237 + '.md'
        result = self.run_batch()
        self.assertEqual((result['created'], result['verified'], result['errors']), (1, 1, []))

    def test_create_replay_fsync_and_private_permissions(self):
        with patch.object(m.os, 'fsync', wraps=os.fsync) as sync:
            result = self.run_batch()
        self.assertGreater(sync.call_count, 3)
        self.assertEqual((result['created'], result['verified'], result['errors']), (1, 1, []))
        note = Path(self.root) / self.snapshot['canonical_path']
        before = note.stat().st_mtime_ns
        result = self.run_batch()
        self.assertEqual((result['identical'], result['verified']), (1, 1))
        self.assertEqual(note.stat().st_mtime_ns, before)
        self.assertEqual(note.stat().st_mode & 0o777, 0o600)

    def test_user_edit_is_never_overwritten_or_acknowledged(self):
        self.run_batch()
        note = Path(self.root) / self.snapshot['canonical_path']
        note.write_bytes(b'Personal edited note')
        before = note.stat().st_mtime_ns
        self.calls.clear()
        result = self.run_batch()
        self.assertEqual(result['verified'], 0)
        self.assertEqual(result['errors'][0]['code'], 'LOCAL_CONTENT_CONFLICT')
        self.assertEqual(note.read_bytes(), b'Personal edited note')
        self.assertEqual(note.stat().st_mtime_ns, before)
        self.assertFalse(any(name.endswith('_ack') for name, _ in self.calls))

    def test_ack_lost_then_recover_identical_snapshot(self):
        self.fail_ack = True
        first = self.run_batch()
        self.assertEqual((first['created'], first['verified']), (1, 0))
        self.fail_ack = False
        second = self.run_batch()
        self.assertEqual((second['identical'], second['verified']), (1, 1))

    def test_deleted_file_is_recreated_despite_past_ack(self):
        self.run_batch()
        (Path(self.root) / self.snapshot['canonical_path']).unlink()
        self.assertEqual(self.run_batch()['created'], 1)

    def test_new_revision_reports_conflict_and_keeps_old_original(self):
        self.run_batch()
        old = (Path(self.root) / self.snapshot['canonical_path']).read_bytes()
        self.document += 'New published original'
        self.snapshot.update(markdown=self.document, document_hash=m.digest(self.document.encode()), revision_id=str(uuid.uuid4()), row_version=3)
        self.assertEqual(self.run_batch()['verified'], 0)
        self.assertEqual((Path(self.root) / self.snapshot['canonical_path']).read_bytes(), old)

    def test_scope_tamper_and_hash_tamper_before_note_write(self):
        for key, value in [('user_id', str(uuid.uuid4())), ('capture_epoch', 2), ('capture_epoch', True), ('item_id', str(uuid.uuid4())), ('document_hash', 'f'*64), ('snapshot_token', 'bad'), ('extraction_state', 'blocked')]:
            with self.subTest(key=key):
                old = self.snapshot[key]
                self.snapshot[key] = value
                self.assertEqual(self.run_batch()['verified'], 0)
                self.assertFalse((Path(self.root) / '00-inbox').exists())
                self.snapshot[key] = old

    def test_invalid_paths(self):
        for path in ['../evil.md', '/outside.md', 'foo//bar.md', 'foo/../bar.md', 'foo\\bar.md', 'foo/\x00bar.md', '.hidden/note.md', 'foo /bar.md', 'e\u0301.md', 'foo:bar.md', 'foo.txt', 'a'*241+'.md']:
            with self.subTest(path=path), self.assertRaises(m.MaterializationError):
                m.parts_for(path)

    def test_symlink_parent_refused_inside_and_outside(self):
        with m.vault_session(self.root, self.binding):
            pass
        for destination in [self.root, str(Path(self.root).parent)]:
            target = Path(self.root) / '00-inbox'
            target.symlink_to(destination, target_is_directory=True)
            result = self.run_batch()
            self.assertEqual(result['verified'], 0)
            self.assertEqual(result['errors'][0]['code'], 'LOCAL_IO_FAILED')
            target.unlink()

    def test_existing_symlink_note_is_not_followed(self):
        with m.vault_session(self.root, self.binding):
            pass
        parent = Path(self.root) / '00-inbox'
        parent.mkdir()
        target = Path(self.root) / 'original.md'
        target.write_text('user content')
        (parent / '中文.md').symlink_to(target)
        self.assertEqual(self.run_batch()['verified'], 0)
        self.assertEqual(target.read_text(), 'user content')

    def test_fifo_is_refused_without_blocking(self):
        with m.vault_session(self.root, self.binding):
            pass
        parent = Path(self.root) / '00-inbox'
        parent.mkdir()
        os.mkfifo(parent / '中文.md')
        self.assertEqual(self.run_batch()['verified'], 0)

    def test_binding_rejects_other_user_device_or_project(self):
        self.run_batch()
        for kwargs in [{'user_id': str(uuid.uuid4())}, {'device_id': str(uuid.uuid4())}, {'project': 'https://other.example'}]:
            with self.subTest(kwargs=kwargs), self.assertRaisesRegex(m.MaterializationError, 'VAULT_BINDING_CONFLICT'):
                with m.vault_session(self.root, {**self.binding, **kwargs}):
                    self.fail('Must not enter')

    def test_first_binding_refuses_existing_vault(self):
        (Path(self.root) / 'existing.md').write_text('original')
        with self.assertRaisesRegex(m.MaterializationError, 'NEW_VAULT_MUST_BE_EMPTY'):
            self.run_batch()
        self.assertFalse(self.calls)

    def test_root_symlink_refused(self):
        link = Path(self.root) / 'alias'
        link.symlink_to(self.root, target_is_directory=True)
        with self.assertRaisesRegex(m.MaterializationError, 'ROOT_NOT_CANONICAL'):
            with m.vault_session(str(link), self.binding):
                self.fail('Must not enter')

    def test_concurrent_run_refused(self):
        with m.vault_session(self.root, self.binding):
            with self.assertRaisesRegex(m.MaterializationError, 'LOCAL_RUN_ACTIVE'):
                self.run_batch()

    def test_no_replace_race_preserves_other_writer(self):
        original = os.link
        def race(src, dst, **kwargs):
            fd = os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=kwargs['dst_dir_fd'])
            os.write(fd, b'Other writer')
            os.close(fd)
            return original(src, dst, **kwargs)
        with patch.object(m.os, 'link', side_effect=race):
            # Bind separately because the binding itself also uses link.
            fd = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY)
            try:
                with self.assertRaisesRegex(m.MaterializationError, 'LOCAL_CONTENT_CONFLICT'):
                    m.create_or_verify(fd, 'race.md', b'Our bytes')
            finally:
                os.close(fd)
        self.assertEqual((Path(self.root) / 'race.md').read_bytes(), b'Other writer')
        self.assertFalse(any(p.name.startswith('.pa-tmp-') for p in Path(self.root).iterdir()))

    def test_no_body_in_reports(self):
        self.fail_ack = True
        report = json.dumps(self.run_batch())
        self.assertNotIn('SENTINEL', report)
        self.assertNotIn('中文.md', report)

    def test_bounded_scan_explicit_resume(self):
        report = self.run_batch(max_items=1)
        self.assertTrue(report['more'])
        self.assertEqual(report['next_after'], self.item)
        self.assertEqual(self.run_batch(start_after=report['next_after'])['attempted'], 0)

    def test_bad_ack_is_not_success(self):
        rpc = self.rpc
        self.rpc = lambda name, args: {} if name.endswith('_ack') else rpc(name, args)
        report = self.run_batch()
        self.assertEqual(report['verified'], 0)
        self.assertEqual(report['errors'][0]['code'], 'ACK_INVALID')

    def test_gate_off_and_missing_epoch_no_network(self):
        with patch.dict(os.environ, {}, clear=True), patch.object(sys, 'argv', ['worker']), patch.object(m, 'rpc_client') as client:
            with self.assertRaisesRegex(m.MaterializationError, 'MATERIALIZER_DISABLED'):
                m.main()
            client.assert_not_called()
        with patch.dict(os.environ, {'KNOWLEDGE_MATERIALIZER_V2': 'on'}, clear=True), patch.object(sys, 'argv', ['worker']), patch.object(m, 'rpc_client') as client:
            with self.assertRaisesRegex(m.MaterializationError, 'EPOCH_REQUIRED'):
                m.main()
            client.assert_not_called()

    def test_https_only_and_no_url_credentials(self):
        for url in ['http://project.example', 'https://user:secret@project.example', 'https://project.example/path', 'https://project.example?q=secret']:
            with self.subTest(url=url), self.assertRaises(m.MaterializationError):
                m.rpc_client(url, 'key')

    def test_scoped_transport_never_sends_service_role_apikey(self):
        with patch.object(m.urllib.request, 'build_opener') as make:
            response = make.return_value.open.return_value.__enter__.return_value
            response.read.return_value = b'[]'
            rpc = m.rpc_client('https://pa.example', 'a' * 43, scoped=True)
            params = {'p_user': self.user, 'p_epoch': 1, 'p_after': None, 'p_limit': 25}
            self.assertEqual(rpc('knowledge_materialization_list', params), [])
            request = make.return_value.open.call_args.args[0]
            self.assertEqual(request.full_url, 'https://pa.example/api/knowledge-materialization')
            self.assertFalse(request.has_header('Apikey'))
            self.assertEqual(json.loads(request.data), {'version': 1, 'operation': 'list', 'params': params})
            self.assertEqual(make.return_value.open.call_args.kwargs['timeout'], 20)

    def test_default_transport_does_not_fall_back_to_service_key(self):
        config = {'KNOWLEDGE_MATERIALIZER_V2': 'on', 'KNOWLEDGE_MATERIALIZER_EPOCH': '1',
                  'PA_MATERIALIZER_ORIGIN': 'https://pa.example', 'SUPABASE_SERVICE_ROLE_KEY': 'private-service-key'}
        with patch.dict(os.environ, config, clear=True), patch.object(sys, 'argv', ['worker']):
            with self.assertRaisesRegex(m.MaterializationError, 'MATERIALIZER_TOKEN_REQUIRED'):
                m.main()

    def test_scoped_transport_rejects_redirect(self):
        with patch.object(m.urllib.request, 'build_opener') as make:
            make.return_value.open.side_effect = urllib.error.HTTPError('https://pa.example', 302, 'redirect', {}, io.BytesIO(b''))
            rpc = m.rpc_client('https://pa.example', 'a' * 43, scoped=True)
            with self.assertRaisesRegex(m.MaterializationError, 'MATERIALIZATION_RPC_FAILED'):
                rpc('knowledge_materialization_list', {})
            self.assertIsNone(m.NoRedirect().redirect_request(None, None, 302, 'redirect', {}, 'https://other.example'))

    def test_epoch_list_failure_returns_fixed_code_and_resume_cursor(self):
        def revoked(name, args):
            raise m.MaterializationError('MATERIALIZATION_EPOCH_CHANGED')
        self.rpc = revoked
        report = self.run_batch()
        self.assertEqual(report['attempted'], 0)
        self.assertEqual(report['errors'], [{'code': 'MATERIALIZATION_EPOCH_CHANGED'}])
        self.assertTrue(report['more'])
        self.assertIsNone(report['next_after'])

    def test_transport_outage_mid_batch_keeps_last_completed_cursor(self):
        first, second = sorted([self.item, str(uuid.uuid4())])
        self.item = first
        self.snapshot['item_id'] = first
        original = self.rpc
        def unavailable(name, args):
            if name.endswith('_list'):
                return [first, second]
            if args.get('p_item') == second:
                raise m.MaterializationError('MATERIALIZATION_RPC_FAILED')
            return original(name, args)
        self.rpc = unavailable
        report = self.run_batch()
        self.assertEqual(report['verified'], 1)
        self.assertTrue(report['more'])
        self.assertEqual(report['next_after'], first)
        self.assertEqual(report['errors'], [{'item_id': second, 'code': 'MATERIALIZATION_RPC_FAILED'}])

    def test_unknown_http_error_and_truncated_body_never_escape(self):
        samples = [
            (urllib.error.HTTPError('https://project.example', 409, 'SECRET', {}, io.BytesIO(b'{"message":"MATERIALIZATION_EPOCH_CHANGED"}')), 'MATERIALIZATION_EPOCH_CHANGED'),
            (urllib.error.HTTPError('https://project.example', 409, 'SECRET', {}, io.BytesIO(b'{"message":"secret body"}')), 'MATERIALIZATION_RPC_FAILED'),
            (urllib.error.HTTPError('https://project.example', 409, 'SECRET', {}, io.BytesIO(b'{"message":{}}')), 'MATERIALIZATION_RPC_FAILED'),
            (http.client.IncompleteRead(b'secret body'), 'MATERIALIZATION_RPC_FAILED'),
            (urllib.error.HTTPError('https://pa.example', 503, 'offline', {}, io.BytesIO(b'{"message":"MATERIALIZATION_TRANSPORT_UNAVAILABLE"}')), 'MATERIALIZATION_RPC_FAILED'),
        ]
        for failure, code in samples:
            with self.subTest(code=code), patch.object(m.urllib.request, 'build_opener') as make:
                make.return_value.open.side_effect = failure
                rpc = m.rpc_client('https://project.example', 'secret-key')
                with self.assertRaises(m.MaterializationError) as caught:
                    rpc('knowledge_materialization_list', {})
                self.assertEqual(str(caught.exception), code)
                self.assertNotIn('secret', str(caught.exception))

    # ── 2026-10-06: imported bodies, pending scan, grant expiry ──────────────
    def test_partial_import_snapshot_is_written_and_acknowledged(self):
        self.snapshot['extraction_state'] = 'partial'
        result = self.run_batch()
        self.assertEqual((result['created'], result['verified'], result['errors']), (1, 1, []))

    def test_pending_scan_uses_the_device_scoped_list(self):
        result = self.run_batch(scan='pending')
        self.assertEqual(result['verified'], 1)
        lists = [(name, args) for name, args in self.calls if 'list' in name]
        self.assertEqual({name for name, _ in lists}, {'knowledge_materialization_list_pending'})
        self.assertEqual(lists[0][1], {'p_user': self.user, 'p_epoch': 1, 'p_device': self.device, 'p_after': None, 'p_limit': 100})
        self.calls.clear()
        self.run_batch()
        self.assertEqual({name for name, _ in self.calls if 'list' in name}, {'knowledge_materialization_list'})
        with self.assertRaisesRegex(m.MaterializationError, 'CONFIG_INVALID'):
            self.run_batch(scan='everything')

    def test_a_persistently_conflicting_item_does_not_starve_later_items(self):
        first, second = sorted([self.item, str(uuid.uuid4())])
        documents = {}
        for item in (first, second):
            body = f'正文 {item}\n'
            documents[item] = {**self.snapshot, 'item_id': item, 'canonical_path': f'00-inbox/{item}.md', 'markdown': body,
                               'document_hash': m.digest(body.encode())}
        def rpc(name, args):
            if 'list' in name:
                return [] if args['p_after'] else [first, second]
            if name.endswith('_snapshot'):
                return documents[args['p_item']]
            return {'status': 'verified_at_ack', 'device_id': self.device, 'revision_id': self.snapshot['revision_id']}
        # Bind the empty vault first, then a user note occupies the first item's path.
        self.rpc = lambda name, args: []
        self.run_batch()
        (Path(self.root) / '00-inbox').mkdir(mode=0o700)
        (Path(self.root) / '00-inbox' / f'{first}.md').write_bytes(b'user note')
        self.rpc = rpc
        report = self.run_batch(scan='pending', max_items=2)
        self.assertEqual(report['errors'], [{'item_id': first, 'code': 'LOCAL_CONTENT_CONFLICT'}])
        self.assertEqual((report['created'], report['verified']), (1, 1))
        self.assertEqual((Path(self.root) / '00-inbox' / f'{first}.md').read_bytes(), b'user note')

    def test_run_size_bounds(self):
        self.assertEqual(self.run_batch(max_items=5000)['verified'], 1)
        with self.assertRaisesRegex(m.MaterializationError, 'CONFIG_INVALID'):
            self.run_batch(max_items=5001)

    def test_revoked_or_expired_grant_has_a_fixed_code_and_stops(self):
        with patch.object(m.urllib.request, 'build_opener') as make:
            make.return_value.open.side_effect = urllib.error.HTTPError('https://pa.example', 503, 'x', {}, io.BytesIO(b'{"message":"MATERIALIZATION_GRANT_INACTIVE"}'))
            rpc = m.rpc_client('https://pa.example', 'a' * 43, scoped=True)
            with self.assertRaisesRegex(m.MaterializationError, '^MATERIALIZATION_GRANT_INACTIVE$'):
                rpc('knowledge_materialization_list_pending', {})
        original = self.rpc
        def inactive(name, args):
            if name.endswith('_snapshot'):
                raise m.MaterializationError('MATERIALIZATION_GRANT_INACTIVE')
            return original(name, args)
        self.rpc = inactive
        report = self.run_batch()
        self.assertTrue(report['more'])
        self.assertEqual(report['errors'], [{'item_id': self.item, 'code': 'MATERIALIZATION_GRANT_INACTIVE'}])

    def test_scan_mode_and_size_come_from_the_environment(self):
        base = {'KNOWLEDGE_MATERIALIZER_V2': 'on', 'KNOWLEDGE_MATERIALIZER_EPOCH': '1', 'KNOWLEDGE_MATERIALIZER_VAULT': self.root,
                'KNOWLEDGE_MATERIALIZER_USER_ID': self.user, 'KNOWLEDGE_MATERIALIZER_DEVICE_ID': self.device,
                'PA_MATERIALIZER_ORIGIN': 'https://pa.example', 'PA_MATERIALIZER_TOKEN': 'a' * 43}
        for extra, expected in [({}, ('full', 2000)), ({'KNOWLEDGE_MATERIALIZER_SCAN': 'pending'}, ('pending', 500)),
                                ({'KNOWLEDGE_MATERIALIZER_SCAN': 'pending', 'KNOWLEDGE_MATERIALIZER_MAX': '7'}, ('pending', 7))]:
            with self.subTest(extra=extra), patch.dict(os.environ, {**base, **extra}, clear=True), patch.object(sys, 'argv', ['worker']), \
                    patch.object(m, 'run_batch', return_value={'errors': [], 'more': False}) as run, patch('builtins.print'):
                self.assertEqual(m.main(), 0)
                self.assertEqual((run.call_args.kwargs['scan'], run.call_args.kwargs['max_items']), expected)
        for extra, code in [({'KNOWLEDGE_MATERIALIZER_SCAN': 'all'}, 'SCAN_INVALID'), ({'KNOWLEDGE_MATERIALIZER_MAX': '0'}, 'MAX_INVALID'),
                            ({'KNOWLEDGE_MATERIALIZER_MAX': 'x'}, 'MAX_INVALID')]:
            with self.subTest(extra=extra), patch.dict(os.environ, {**base, **extra}, clear=True), patch.object(sys, 'argv', ['worker']):
                with self.assertRaisesRegex(m.MaterializationError, code):
                    m.main()

    # ── 2026-10-07: canonical-markdown-v2 in-place format migration ──────────
    def v2_snapshot(self, body='---\nmaterializer_version: "canonical-markdown-v2"\n---\n\n正文\r\n秘密 SENTINEL\n'):
        return {**self.snapshot, 'version': 'canonical-markdown-v2', 'markdown': body, 'document_hash': m.digest(body.encode()),
                'replaces_document_hash': m.digest(self.document.encode())}

    def materialize_v1_then(self, v2):
        self.run_batch()  # v1 written and acknowledged
        self.snapshot = v2
        self.document = v2['markdown']
        return self.run_batch()

    def note(self):
        return Path(self.root) / self.snapshot['canonical_path']

    def test_v2_replaces_the_unedited_v1_document_and_keeps_a_verified_backup(self):
        v1 = self.document
        report = self.materialize_v1_then(self.v2_snapshot())
        self.assertEqual((report['replaced'], report['verified'], report['errors']), (1, 1, []))
        self.assertEqual(self.note().read_bytes(), self.document.encode())
        self.assertEqual(self.note().stat().st_mode & 0o777, 0o600)
        backup = Path(self.root) / '.pa-materializer-replaced' / self.item / (m.digest(v1.encode()) + '.md')
        self.assertEqual(backup.read_bytes(), v1.encode())
        self.assertEqual(backup.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.run_batch()['identical'], 1)  # replay converges

    def test_v2_never_replaces_an_edited_note(self):
        self.run_batch()
        self.note().write_bytes(b'my edits')
        self.snapshot = self.v2_snapshot()
        self.document = self.snapshot['markdown']
        report = self.run_batch()
        self.assertEqual(report['errors'], [{'item_id': self.item, 'code': 'LOCAL_CONTENT_CONFLICT'}])
        self.assertEqual(self.note().read_bytes(), b'my edits')
        self.assertFalse((Path(self.root) / '.pa-materializer-replaced').exists())

    def test_backup_with_other_bytes_refuses_the_migration(self):
        v1 = self.document
        self.run_batch()
        folder = Path(self.root) / '.pa-materializer-replaced' / self.item
        folder.mkdir(parents=True)
        (folder / (m.digest(v1.encode()) + '.md')).write_bytes(b'not the original')
        self.snapshot = self.v2_snapshot()
        report = self.run_batch()
        self.assertEqual(report['errors'][0]['code'], 'LOCAL_CONTENT_CONFLICT')
        self.assertEqual(self.note().read_bytes(), v1.encode())

    def test_a_change_between_check_and_rename_is_not_overwritten(self):
        self.run_batch()
        self.snapshot = self.v2_snapshot()
        original = m.read_regular
        calls = {'n': 0}
        def racing(parent, name, maximum=m.MAX_DOCUMENT):
            data = original(parent, name, maximum)
            if not name.startswith('.') and name.endswith('.md') and data == b'---\ncanonical_id: "\xe5\x9b\xba\xe5\xae\x9a\xe8\xba\xab\xe4\xbb\xbd"\n---\n\n\xe6\xad\xa3\xe6\x96\x87\r\n\xe7\xa7\x98\xe5\xaf\x86 SENTINEL\n':
                calls['n'] += 1
                if calls['n'] == 3:  # the re-check right before rename
                    return b'edited meanwhile'
            return data
        with patch.object(m, 'read_regular', side_effect=racing):
            report = self.run_batch()
        self.assertEqual(report['errors'][0]['code'], 'LOCAL_CONTENT_CONFLICT')
        self.assertEqual(report['replaced'], 0)

    def test_crash_after_backup_before_rename_recovers(self):
        self.run_batch()
        self.snapshot = self.v2_snapshot()
        self.document = self.snapshot['markdown']
        with patch.object(m.os, 'rename', side_effect=OSError('crash')):
            self.assertEqual(self.run_batch()['replaced'], 0)
        report = self.run_batch()
        self.assertEqual((report['replaced'], report['verified'], report['errors']), (1, 1, []))

    def test_v2_requires_a_valid_replaces_hash(self):
        for value in (None, 'F' * 64, 'abc'):
            with self.subTest(value=value):
                snapshot = self.v2_snapshot()
                if value is None:
                    snapshot.pop('replaces_document_hash')
                else:
                    snapshot['replaces_document_hash'] = value
                with self.assertRaisesRegex(m.MaterializationError, 'SNAPSHOT_INVALID'):
                    m.validate_snapshot(snapshot, self.user, 1, self.item)

if __name__ == '__main__':
    unittest.main()

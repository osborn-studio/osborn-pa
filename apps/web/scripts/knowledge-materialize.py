#!/usr/bin/env python3
"""Opt-in, single-account canonical Markdown consumer. Standard-library only.

Never replaces a different existing note. No local dedupe/path policy. Cloud
acks are historical observations, not a promise of perpetual filesystem sync.
"""
import contextlib
import fcntl
import hashlib
import http.client
import json
import os
import re
import stat
import sys
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import uuid

MAX_DOCUMENT = 3 * 1024 * 1024
UUID = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
HASH = re.compile(r'^[0-9a-f]{64}$')
NOFOLLOW = os.O_NOFOLLOW
DIRECTORY = os.O_DIRECTORY

class MaterializationError(Exception):
    pass

def require(ok, code):
    if not ok:
        raise MaterializationError(code)

def digest(data):
    return hashlib.sha256(data).hexdigest()

def parts_for(path):
    require(isinstance(path, str) and not any(0xD800 <= ord(c) <= 0xDFFF for c in path), 'PATH_INVALID')
    require(isinstance(path, str) and 0 < len(path.encode('utf-8')) <= 1024 and path.endswith('.md'), 'PATH_INVALID')
    require(unicodedata.normalize('NFC', path) == path and not re.search(r'[\x00-\x1f\x7f:\\]', path), 'PATH_INVALID')
    parts = path.split('/')
    require(all(p and not p.startswith('.') and not p.endswith((' ', '.')) and len(p.encode('utf-8')) <= 240 for p in parts), 'PATH_INVALID')
    return parts

def read_regular(parent, name, maximum=MAX_DOCUMENT):
    fd = os.open(name, os.O_RDONLY | NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_size <= maximum, 'LOCAL_FILE_INVALID')
        with os.fdopen(fd, 'rb', closefd=False) as stream:
            data = stream.read(maximum + 1)
        require(len(data) <= maximum, 'LOCAL_FILE_INVALID')
        return data
    finally:
        os.close(fd)

def create_or_verify(parent, name, data):
    """Atomic no-replace publication. Recover crash/ACK loss via byte equality."""
    try:
        previous = read_regular(parent, name)
    except FileNotFoundError:
        previous = None
    if previous is not None:
        require(previous == data, 'LOCAL_CONTENT_CONFLICT')
        return 'identical'
    temporary = '.pa-tmp-' + uuid.uuid4().hex
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | NOFOLLOW, 0o600, dir_fd=parent)
    try:
        with os.fdopen(fd, 'wb', closefd=False) as stream:
            stream.write(data)
            stream.flush()
            os.fsync(fd)
        try:
            os.link(temporary, name, src_dir_fd=parent, dst_dir_fd=parent, follow_symlinks=False)
            result = 'created'
        except FileExistsError:
            require(read_regular(parent, name) == data, 'LOCAL_CONTENT_CONFLICT')
            result = 'identical'
        os.fsync(parent)
        return result
    finally:
        os.close(fd)
        os.unlink(temporary, dir_fd=parent)
        os.fsync(parent)

@contextlib.contextmanager
def vault_session(root, binding):
    require(isinstance(root, str) and os.path.isabs(root) and root == os.path.realpath(root), 'ROOT_NOT_CANONICAL')
    # Traverse with directory descriptors and NOFOLLOW, including root ancestors.
    fd = os.open('/', os.O_RDONLY | DIRECTORY)
    try:
        for name in root.split('/')[1:]:
            require(bool(name), 'ROOT_NOT_CANONICAL')
            nxt = os.open(name, os.O_RDONLY | DIRECTORY | NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = nxt
        lock = os.open('.pa-materializer.lock', os.O_RDWR | os.O_CREAT | NOFOLLOW | os.O_NONBLOCK, 0o600, dir_fd=fd)
        try:
            require(stat.S_ISREG(os.fstat(lock).st_mode), 'LOCAL_LOCK_INVALID')
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise MaterializationError('LOCAL_RUN_ACTIVE') from None
            if '.pa-materializer-binding.json' not in os.listdir(fd):
                require(set(os.listdir(fd)) <= {'.pa-materializer.lock'}, 'NEW_VAULT_MUST_BE_EMPTY')
            data = json.dumps({'version': 1, 'root': root, **binding}, sort_keys=True, separators=(',', ':')).encode('utf-8')
            try:
                create_or_verify(fd, '.pa-materializer-binding.json', data)
            except MaterializationError:
                raise MaterializationError('VAULT_BINDING_CONFLICT') from None
            yield fd
        finally:
            os.close(lock)
    finally:
        os.close(fd)

def validate_snapshot(snapshot, user, epoch, item):
    require(isinstance(snapshot, dict) and snapshot.get('version') in ('canonical-markdown-v1', 'canonical-markdown-v2'), 'SNAPSHOT_INVALID')
    # v2 names the only bytes it may replace: the deterministic v1 document of the same revision.
    require(snapshot['version'] == 'canonical-markdown-v1' or HASH.fullmatch(str(snapshot.get('replaces_document_hash', ''))), 'SNAPSHOT_INVALID')
    require(snapshot.get('user_id') == user and type(snapshot.get('capture_epoch')) is int and snapshot.get('capture_epoch') == epoch and snapshot.get('item_id') == item, 'SNAPSHOT_SCOPE_INVALID')
    require(all(UUID.fullmatch(str(snapshot.get(k, ''))) for k in ('item_id', 'canonical_id', 'revision_id')), 'SNAPSHOT_INVALID')
    require(type(snapshot.get('row_version')) is int and snapshot['row_version'] > 0 and snapshot.get('extraction_state') in ('complete', 'partial'), 'SNAPSHOT_INVALID')
    require(all(HASH.fullmatch(str(snapshot.get(k, ''))) for k in ('document_hash', 'snapshot_token')), 'SNAPSHOT_INVALID')
    require(isinstance(snapshot.get('markdown'), str), 'SNAPSHOT_INVALID')
    data = snapshot['markdown'].encode('utf-8', errors='strict')
    require(len(data) <= MAX_DOCUMENT and digest(data) == snapshot['document_hash'], 'SNAPSHOT_HASH_INVALID')
    return parts_for(snapshot.get('canonical_path')), data

def open_child_dir(parent, name):
    try:
        os.mkdir(name, 0o700, dir_fd=parent)
        os.fsync(parent)
    except FileExistsError:
        pass
    return os.open(name, os.O_RDONLY | DIRECTORY | NOFOLLOW, dir_fd=parent)

def backup_original(root_fd, item, data):
    """Independent, verified, durable copy of replaced bytes: .pa-materializer-replaced/<item>/<sha256>.md"""
    outer = open_child_dir(root_fd, '.pa-materializer-replaced')
    try:
        inner = open_child_dir(outer, item)
        try:
            create_or_verify(inner, digest(data) + '.md', data)
            os.fsync(inner)
        finally:
            os.close(inner)
        os.fsync(outer)
    finally:
        os.close(outer)
    os.fsync(root_fd)

def migrate_format(root_fd, parent, name, data, snapshot):
    """canonical-markdown v1 -> v2 of the same revision: replace only the exact, unedited v1 bytes."""
    replaces = snapshot['replaces_document_hash']
    previous = read_regular(parent, name)
    require(digest(previous) == replaces, 'LOCAL_CONTENT_CONFLICT')
    backup_original(root_fd, snapshot['item_id'], previous)
    temporary = '.pa-tmp-' + uuid.uuid4().hex
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | NOFOLLOW, 0o600, dir_fd=parent)
    try:
        with os.fdopen(fd, 'wb', closefd=False) as stream:
            stream.write(data)
            stream.flush()
            os.fsync(fd)
        # Last check before the atomic rename; a write landing after it is the documented residual risk.
        require(digest(read_regular(parent, name)) == replaces, 'LOCAL_CONTENT_CONFLICT')
        os.rename(temporary, name, src_dir_fd=parent, dst_dir_fd=parent)
        temporary = None
        os.fsync(parent)
    finally:
        os.close(fd)
        if temporary is not None:
            os.unlink(temporary, dir_fd=parent)
            os.fsync(parent)
    require(read_regular(parent, name) == data, 'LOCAL_CONTENT_CONFLICT')
    return 'replaced'

def write_snapshot(root_fd, snapshot, user, epoch, item):
    parts, data = validate_snapshot(snapshot, user, epoch, item)
    fd = os.dup(root_fd)
    try:
        for name in parts[:-1]:
            try:
                os.mkdir(name, 0o700, dir_fd=fd)
                os.fsync(fd)
            except FileExistsError:
                pass
            nxt = os.open(name, os.O_RDONLY | DIRECTORY | NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = nxt
        try:
            result = create_or_verify(fd, parts[-1], data)
        except MaterializationError as error:
            if str(error) != 'LOCAL_CONTENT_CONFLICT' or snapshot['version'] != 'canonical-markdown-v2':
                raise
            result = migrate_format(root_fd, fd, parts[-1], data, snapshot)
        # Re-read before ACK; changes after this observation remain possible and
        # are why ACK explicitly means verified_at_ack, not continuous sync.
        require(read_regular(fd, parts[-1]) == data, 'LOCAL_CONTENT_CONFLICT')
        return result
    finally:
        os.close(fd)

# Imported (unverified) bodies arrive as 'partial' snapshots labelled in the document itself.
# scan='pending' asks only for items this device has not acknowledged at their current version
# (hourly); scan='full' re-lists everything to detect local deletion or edits (daily).
FATAL = ('MATERIALIZATION_EPOCH_CHANGED', 'MATERIALIZATION_RPC_FAILED', 'RPC_RESPONSE_TOO_LARGE', 'MATERIALIZATION_GRANT_INACTIVE')

def run_batch(rpc, root, user, epoch, device, project, max_items=100, start_after=None, scan='full'):
    require(bool(UUID.fullmatch(user)) and bool(UUID.fullmatch(device)) and scan in ('full', 'pending'), 'CONFIG_INVALID')
    require(type(epoch) is int and epoch >= 0 and type(max_items) is int and 1 <= max_items <= 5000, 'CONFIG_INVALID')
    report = {'attempted': 0, 'verified': 0, 'created': 0, 'identical': 0, 'replaced': 0, 'errors': [], 'more': False}
    scope = {'p_user': user, 'p_epoch': epoch}
    require(start_after is None or bool(UUID.fullmatch(start_after)), 'CURSOR_INVALID')
    after = start_after
    with vault_session(root, {'user_id': user, 'device_id': device, 'project': project}) as root_fd:
        while report['attempted'] < max_items:
            limit = min(100, max_items - report['attempted'])
            try:
                if scan == 'pending':
                    items = rpc('knowledge_materialization_list_pending', {**scope, 'p_device': device, 'p_after': after, 'p_limit': limit})
                else:
                    items = rpc('knowledge_materialization_list', {**scope, 'p_after': after, 'p_limit': limit})
            except MaterializationError as error:
                report['errors'].append({'code': str(error)})
                report.update(more=True, next_after=after)
                return report
            require(isinstance(items, list) and len(items) <= limit and all(isinstance(x, str) and UUID.fullmatch(x) for x in items)
                    and items == sorted(set(items)) and all(after is None or x > after for x in items), 'LIST_INVALID')
            if not items:
                break
            for item in items:
                report['attempted'] += 1
                try:
                    snapshot = rpc('knowledge_materialization_snapshot', {**scope, 'p_item': item})
                    result = write_snapshot(root_fd, snapshot, user, epoch, item)
                    report[result] += 1
                    ack = rpc('knowledge_materialization_ack', {**scope, 'p_device': device, 'p_item': item,
                              'p_snapshot_token': snapshot['snapshot_token'], 'p_document_hash': snapshot['document_hash']})
                    require(isinstance(ack, dict) and ack.get('status') == 'verified_at_ack' and ack.get('device_id') == device
                            and ack.get('revision_id') == snapshot['revision_id'], 'ACK_INVALID')
                    report['verified'] += 1
                except (MaterializationError, OSError, UnicodeError) as error:
                    code = str(error) if isinstance(error, MaterializationError) else 'LOCAL_IO_FAILED'
                    report['errors'].append({'item_id': item, 'code': code})
                    if code in FATAL:
                        # Keep the last completed cursor so uncertain writes/ACKs
                        # are retried with identical bytes, never skipped.
                        report.update(more=True, next_after=after)
                        return report
                after = item
            if len(items) < limit:
                break
        report['more'] = report['attempted'] == max_items
        report['next_after'] = after if report['more'] else None
    return report

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

def rpc_client(url, key, *, scoped=False):
    parsed = urllib.parse.urlsplit(url)
    require(parsed.scheme == 'https' and parsed.hostname and not parsed.username and not parsed.password
            and parsed.path in ('', '/') and not parsed.query and not parsed.fragment, 'SUPABASE_URL_INVALID')
    require(bool(re.fullmatch(r'[A-Za-z0-9_-]{43,128}', key)) if scoped else bool(key), 'MATERIALIZER_TOKEN_REQUIRED' if scoped else 'SERVICE_KEY_REQUIRED')
    base = url.rstrip('/')
    opener = urllib.request.build_opener(NoRedirect())
    def rpc(name, params):
        require(name in ('knowledge_materialization_list', 'knowledge_materialization_list_pending', 'knowledge_materialization_snapshot', 'knowledge_materialization_ack'), 'RPC_INVALID')
        payload = {'version': 1, 'operation': name.removeprefix('knowledge_materialization_'), 'params': params} if scoped else params
        headers = {'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'}
        if not scoped:
            headers['apikey'] = key
        request = urllib.request.Request(base + ('/api/knowledge-materialization' if scoped else '/rest/v1/rpc/' + name),
                                         data=json.dumps(payload).encode('utf-8'), method='POST', headers=headers)
        try:
            with opener.open(request, timeout=20) as response:
                data = response.read(16 * 1024 * 1024 + 1)
            require(len(data) <= 16 * 1024 * 1024, 'RPC_RESPONSE_TOO_LARGE')
            return json.loads(data)
        except urllib.error.HTTPError as error:
            # PostgREST's SQLSTATE is shared by these errors. Accept only an
            # exact server-owned message from a small bounded JSON response.
            allowed = {'MATERIALIZATION_EPOCH_CHANGED', 'MATERIALIZATION_UNAVAILABLE',
                       'MATERIALIZATION_PATH_CONFLICT', 'MATERIALIZATION_LEGACY_WRITER_ACTIVE',
                       'MATERIALIZATION_DEVICE_REQUIRED', 'MATERIALIZATION_SNAPSHOT_CHANGED',
                       'MATERIALIZATION_QUEUE_CONFLICT', 'MATERIALIZATION_GRANT_INACTIVE'}
            code = 'MATERIALIZATION_RPC_FAILED'
            try:
                raw = error.read(4097)
                if len(raw) <= 4096:
                    payload = json.loads(raw)
                    if isinstance(payload, dict) and isinstance(payload.get('message'), str) and payload['message'] in allowed:
                        code = payload['message']
            except (ValueError, OSError, http.client.HTTPException):
                pass
            finally:
                error.close()
            raise MaterializationError(code) from None
        except (urllib.error.URLError, ValueError, TimeoutError, OSError, http.client.HTTPException):
            raise MaterializationError('MATERIALIZATION_RPC_FAILED') from None
    return rpc

def main():
    require(len(sys.argv) == 1, 'NO_ARGUMENTS_SUPPORTED')
    require(os.environ.get('KNOWLEDGE_MATERIALIZER_V2') == 'on', 'MATERIALIZER_DISABLED')
    root = os.environ.get('KNOWLEDGE_MATERIALIZER_VAULT', '')
    user = os.environ.get('KNOWLEDGE_MATERIALIZER_USER_ID', '')
    device = os.environ.get('KNOWLEDGE_MATERIALIZER_DEVICE_ID', '')
    epoch_string = os.environ.get('KNOWLEDGE_MATERIALIZER_EPOCH', '')
    require(bool(re.fullmatch(r'0|[1-9][0-9]{0,15}', epoch_string)), 'EPOCH_REQUIRED')
    transport = os.environ.get('KNOWLEDGE_MATERIALIZER_TRANSPORT', 'scoped')
    require(transport in ('scoped', 'service-role'), 'TRANSPORT_INVALID')
    if transport == 'scoped':
        url = os.environ.get('PA_MATERIALIZER_ORIGIN', '')
        rpc = rpc_client(url, os.environ.get('PA_MATERIALIZER_TOKEN', ''), scoped=True)
    else:
        # Explicit operator-only compatibility path, never an automatic fallback.
        url = os.environ.get('SUPABASE_URL', '')
        rpc = rpc_client(url, os.environ.get('SUPABASE_SERVICE_ROLE_KEY', ''))
    scan = os.environ.get('KNOWLEDGE_MATERIALIZER_SCAN', 'full')
    require(scan in ('full', 'pending'), 'SCAN_INVALID')
    max_string = os.environ.get('KNOWLEDGE_MATERIALIZER_MAX', '500' if scan == 'pending' else '2000')
    require(bool(re.fullmatch(r'[1-9][0-9]{0,3}', max_string)) and int(max_string) <= 5000, 'MAX_INVALID')
    report = run_batch(rpc, root, user, int(epoch_string), device, url.rstrip('/'), max_items=int(max_string),
                       start_after=os.environ.get('KNOWLEDGE_MATERIALIZER_AFTER') or None, scan=scan)
    print(json.dumps(report, ensure_ascii=False))
    return 2 if report['errors'] or report['more'] else 0

if __name__ == '__main__':
    try:
        sys.exit(main())
    except (MaterializationError, OSError, UnicodeError) as error:
        print(json.dumps({'error': str(error) if isinstance(error, MaterializationError) else 'LOCAL_IO_FAILED'}))
        sys.exit(2)

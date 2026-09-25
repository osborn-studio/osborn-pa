"""One local production operator across worktrees; no network or credentials.

This is a host-level lock, not a distributed lock. Other hosts and older tools
must be stopped by the operator. Never remove the lock file (inode stays stable).
"""
from contextlib import contextmanager
from contextvars import ContextVar
import subprocess
from functools import wraps
from pathlib import Path
import argparse
import fcntl
import os


_active_fd = ContextVar('production_lock_fd', default=None)

def production_run(*args, **kwargs):
    fd = _active_fd.get()
    return subprocess.run(*args, **kwargs, pass_fds=(() if fd is None else (fd,)))

def production_popen(*args, **kwargs):
    fd = _active_fd.get()
    return subprocess.Popen(*args, **kwargs, pass_fds=(() if fd is None else (fd,)))

def state_directory(project):
    return Path.home() / '.osborn' / 'pa-production' / project


@contextmanager
def production_operation(project, *, directory=None, ignore_hold=False):
    directory = Path(directory) if directory else state_directory(project)
    directory.mkdir(parents=True, mode=0o700, exist_ok=True)
    fd = os.open(directory / 'operation.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError('PRODUCTION_OPERATION_BUSY') from None
        if not ignore_hold and (directory / 'HOLD').exists():
            raise RuntimeError('PRODUCTION_OPERATIONS_ON_HOLD')
        token = _active_fd.set(fd)
        try:
            yield
        finally:
            _active_fd.reset(token)
    finally:
        os.close(fd)


def guarded(project):
    def decorate(function):
        @wraps(function)
        def run(*args, **kwargs):
            with production_operation(project):
                return function(*args, **kwargs)
        return run
    return decorate


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['hold', 'resume', 'status'])
    parser.add_argument('--project', required=True)
    args = parser.parse_args()
    if not args.project.isalnum():
        parser.error('INVALID_PROJECT')
    directory = state_directory(args.project)
    if args.action == 'status':
        print('HOLD' if (directory / 'HOLD').exists() else 'NO_HOLD')
        return
    if args.action == 'hold':
        # Place the marker even while an existing operation holds the lock.
        # It blocks the next launch; it does not terminate in-flight work.
        directory.mkdir(parents=True, mode=0o700, exist_ok=True)
        (directory / 'HOLD').touch(mode=0o600, exist_ok=True)
    else:
        with production_operation(args.project, ignore_hold=True):
            (directory / 'HOLD').unlink(missing_ok=True)
    print(args.action.upper())


if __name__ == '__main__':
    try:
        main()
    except RuntimeError as error:
        raise SystemExit(str(error)) from None

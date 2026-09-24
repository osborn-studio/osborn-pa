"""Render this reviewed BEGIN/COMMIT migration plan as one transaction.

For trusted, hash-pinned SQL only, not an arbitrary SQL parser or production CLI.
Explicit per-file COMMIT would otherwise let DDL survive a history INSERT error.
"""
import hashlib
import re


def literal(value):
    return "'" + value.replace("'", "''") + "'"


def render_bundle(migrations, expected_versions, *, before_sql="", after_sql="", migration_role=None):
    names = [name for name, _ in migrations]
    if names != sorted(set(names)):
        raise RuntimeError('MIGRATION_ORDER_INVALID')
    parts = ["begin;", "select 'PA_RELEASE_PID:'||pg_backend_pid();", "set local standard_conforming_strings=on;",
             "set local idle_in_transaction_session_timeout='10s';",
             "do $timeout$ begin if current_setting('server_version_num')::integer>=170000 then perform pg_catalog.set_config('transaction_timeout','150s',true); end if; end $timeout$;",
             "set local lock_timeout='5s';", "set local statement_timeout='60s';",
             "lock table supabase_migrations.schema_migrations in exclusive mode;",
             "do $guard$ begin if (select coalesce(array_agg(version order by version),array[]::text[]) from supabase_migrations.schema_migrations) is distinct from array[" +
             ','.join(literal(version) for version in expected_versions) +
             "]::text[] then raise exception 'MIGRATION_HISTORY_CHANGED' using errcode='PA007'; end if; end $guard$;"]
    if migration_role is not None:
        if migration_role != 'postgres':
            raise RuntimeError('MIGRATION_ROLE_UNREVIEWED')
        parts.insert(1, 'set local role postgres;')
        parts.insert(2, "do $role$ begin if current_user <> 'postgres' then raise exception 'MIGRATION_ROLE_CHANGED' using errcode='PA000'; end if; end $role$;")
    parts.append(before_sql)  # trusted policy SQL supplied by the release tool
    for name, statement in migrations:
        match = re.fullmatch(r'(\d{14})_([a-z0-9_]+)\.sql', name)
        if not match:
            raise RuntimeError('MIGRATION_NAME_INVALID')
        begin = list(re.finditer(r'(?im)^\s*begin\s*;\s*$', statement))
        commit = list(re.finditer(r'(?im)^\s*commit\s*;\s*$', statement))
        # These reviewed files have exactly one outer transaction. Fail closed
        # when the convention changes; never silently rewrite arbitrary SQL.
        if len(begin) != 1 or len(commit) != 1 or begin[0].end() >= commit[0].start() or statement[commit[0].end():].strip():
            raise RuntimeError('MIGRATION_TRANSACTION_SHAPE_UNSUPPORTED')
        if re.search(r'(?m)^\s*\\', statement):
            raise RuntimeError('PSQL_META_COMMAND_DENIED')
        body = statement[:begin[0].start()] + statement[begin[0].end():commit[0].start()]
        # A guard for this reviewed plan, not a SQL lexer. Bare END also closes
        # PL/pgSQL blocks; SHA pinning remains the authority for trusted input.
        if re.search(r"(?im)^\s*(?:reset\s+(?:role|all)|set\s+(?:(?:local|session)\s+)?role|set\s+session\s+authorization|rollback|commit|abort|end\s+(?:work|transaction)|prepare\s+transaction|savepoint|release|select\s+(?:pg_catalog\.)?set_config\s*\(\s*'role)\b", body):
            raise RuntimeError('MIGRATION_ROLE_OR_TRANSACTION_ESCAPE')
        tag = '$migration_' + hashlib.sha256(statement.encode()).hexdigest() + '$'
        if tag in statement:
            raise RuntimeError('MIGRATION_DELIMITER_CONFLICT')
        parts.extend([body, "insert into supabase_migrations.schema_migrations(version,name,statements) values (" +
                      literal(match[1]) + ',' + literal(match[2]) + ',array[' + tag + statement + tag + ']::text[]);'])
    parts.append(after_sql)
    parts.append('commit;')
    return '\n'.join(parts)

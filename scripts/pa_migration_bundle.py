"""Render this reviewed BEGIN/COMMIT migration plan as one transaction.

For trusted, hash-pinned SQL only, not an arbitrary SQL parser or production CLI.
Explicit per-file COMMIT would otherwise let DDL survive a history INSERT error.
"""
import hashlib
import re


def literal(value):
    return "'" + value.replace("'", "''") + "'"


def render_bundle(migrations, expected_versions):
    names = [name for name, _ in migrations]
    if names != sorted(set(names)):
        raise RuntimeError('MIGRATION_ORDER_INVALID')
    parts = ["begin;", "set local standard_conforming_strings=on;",
             "set local lock_timeout='5s';", "set local statement_timeout='60s';",
             "lock table supabase_migrations.schema_migrations in exclusive mode;",
             "do $guard$ begin if (select coalesce(array_agg(version order by version),array[]::text[]) from supabase_migrations.schema_migrations) is distinct from array[" +
             ','.join(literal(version) for version in expected_versions) +
             "]::text[] then raise exception 'MIGRATION_HISTORY_CHANGED'; end if; end $guard$;"]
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
    parts.append('commit;')
    return '\n'.join(parts)

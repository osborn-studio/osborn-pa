# CP2 capture/materializer path compatibility

New capture titles are normalized to NFC before sanitization and byte truncation.
Previously a decomposed title could be saved to the cloud but then rejected by
both the SQL materialization snapshot and the Python consumer.

Overwrite requests retain their canonical path only when it satisfies the shared
path constraints: NFC, total UTF-8 length at most 1024 bytes, segments at most
240 bytes, no leading dot or trailing space/dot, no empty segments, controls,
colon or backslash, and a `.md` suffix. Invalid existing paths return 409 before
extraction, canonical replacement, direct writing or queue insertion. They are
not automatically renamed. Duplicate reads and existing notes are unchanged.

Validation: 5,144 Web tests passed before adding one further passing integration
test; 25 focused capture tests and 24 Python materializer tests passed. The added
integration test submits generated synthetic Unicode paths to the actual Python
`parts_for` validator. Python 3 is therefore required for this Web test, and is
already used by CI. No production data or credentials are used.

This fixes path compatibility, not activation: OS identity and exclusive-root
isolation, legacy credential revocation, drain/quarantine, and recovery acceptance
remain gates. The current CLI still requires a broad Supabase service-role key;
its Python RPC allowlist is not a server-enforced credential scope. Do not treat
a dedicated OS account alone as least-privilege cloud access. A scoped transport
or an explicitly reviewed trusted-host credential plan is needed before unattended
installation. No personal materialization or feature flag was activated here.

## Claude CLI Opus 5.5 review and disposition

Actual response model: `claude-opus-5-5`. Tool-less static review of code and
synthetic tests; no private data, no claimed independent test execution.

Accepted: Python lone-surrogate encoding exception now becomes PATH_INVALID;
regression passes. Added actual Python validator integration, repo.create refusal
assertion, legacy duplicate preservation, suffix cases and a 240-byte publication
test. The publication test passes with the existing fixed-size UUID temp name.
Suffix rejection was already enforced at both JS callers; no missing enforcement
was found. Mocks are recreated in beforeEach. Existing paths are not restricted
to classifier folders. Python no-replace byte comparison remains the filesystem
conflict guard. Rare runtime Unicode-version drift remains a compatibility risk;
no private production path inventory was performed for this patch. These tests
address verified findings; the original review verdict is not rewritten into an
unconditional approval. No second external review is claimed.

### Original review

# Review: materialization path contract (diff + `parts_for`)

**Verdict: request changes.** The JS rule and `parts_for` agree on the cases this diff touches. However, the Python validator has a crash path, JS and Python differ on `.md`, the 409 tests don't prove "no rename," and nothing checks that generated paths pass `parts_for`. This is based only on the diff and validator text; I have not run anything.

## Bugs

**1. `parts_for` crashes on lone surrogates instead of raising `PATH_INVALID`.**
`json.loads('"\\ud800.md"')` produces a `str` containing a lone surrogate. `path.encode('utf-8')` then raises `UnicodeEncodeError`, which escapes `require`. Callers that catch `MaterializationError` will crash rather than record a refusal. JS rejects the same input with `isWellFormed()`, so the Python side needs an equivalent check before any `encode`:
```python
require(isinstance(path, str) and not any(0xD800 <= ord(c) <= 0xDFFF for c in path), 'PATH_INVALID')
```

**2. `.md` suffix parity gap: possible permanent stuck state.**
`parts_for` requires `path.endswith('.md')`, which is also case-sensitive. The `safeRelativePath` in the diff does not require it. An existing canonical path such as `05-knowledge/note.MD`, `.markdown`, or one with no extension could pass the cloud check, get overwritten and enqueued, and then be refused by the materializer on every attempt. That breaks "409 before mutation." Either add `value.endsWith(".md")` to `safeRelativePath`, or point to where `capturePath` already enforces it and add a test for it.

**3. The 240-byte headroom may not cover temp filenames.**
`uuid` is imported, which suggests temp files. APFS `NAME_MAX` is 255 bytes, so a 240-byte segment leaves 15 bytes. A name like `.<name>.<uuid4>.tmp` adds more than 40 bytes and would fail with `ENAMETOOLONG` at write time, even though validation passed. Either use a fixed-length temp name (for example `.<uuid>.tmp`, which is always 41 bytes) or reduce the segment cap. Whichever you choose, add a test that writes a 240-byte segment end-to-end.

**4. NFC depends on the Unicode version (P2, residual).**
Node/ICU and Python `unicodedata` can ship different Unicode versions. A string containing code points assigned in only one of them can be NFC in one runtime and not the other. This is rare. I would document it and pin runtimes rather than block on it.

## Test gaps in the diff

**5. The refusal test doesn't assert "never silently renamed."**
The most likely regression is a fallback that generates a fresh path and calls `repo.create`, and `repo.create` is not asserted. Add:
```js
expect(repo.create).not.toHaveBeenCalled();
```
Also assert on any other write the service performs, such as history, update, or lease/claim calls.

**6. `statusCode: 409` alone can pass for the wrong reason.**
Assert the specific error code or body. Also:
- `'folder /note.md'` and `'folder./note.md'` probably fail the `CAPTURE_FOLDERS` / folder check (if one applies to existing paths) before they ever reach the trailing-space/dot rule.
- Use `'05-knowledge/sub /note.md'` together with a control case, `'05-knowledge/sub/note.md'`, that is shown to be accepted. Otherwise the new `/[ .]$/` clause is effectively untested.

**7. The boundary-accept test is thin.**
Add:
- `expect(result.statusCode).not.toBe(409)`, or the expected success shape.
- An assertion that `repo.create` was not called.
- An ASCII boundary: `'x'.repeat(237) + '.md'` should be accepted and `238` rejected. The CJK case alone only covers one byte pattern.

**8. The NFC generation test depends on the source file's encoding.**
`/café-/` holds whatever bytes the editor saved. If the file were ever saved as NFD, the test would check the wrong thing. Use escapes instead:
```js
expect(path).toContain('caf\u00e9-');
expect(path).not.toContain('\u0301');
```

**9. `mockResolvedValue` leakage.**
`deps.extractContent.mockResolvedValue({title:'cafe\u0301',...})` persists unless `beforeEach` resets or recreates `deps`. Confirm that it does.

**10. Missing reject cases for existing paths**, if the earlier part of the file doesn't already cover them:
- lone surrogate `'05-knowledge/\ud800.md'`
- total length over 1024 bytes
- NFD in a folder segment rather than the filename
- missing `.md`, and `.MD`
- `//`
- leading `/`
- `..`
- `\\`
- `:`
- `\x00`
- `\x7f`

**11. Non-overwrite resave of a legacy unsafe-path record.**
If the plain duplicate path also calls `capturePath(..., existingPath)`, records that were valid before this diff (NFD, trailing dot, 241–255 byte segments) would change from `duplicate` to `409`. That is exactly the semantic break AGENTS.md prohibits. Add a test that pins down the intended result for plain resave versus overwrite.

## The core missing test: no cross-language contract check

Nothing in this diff shows that "new paths should be accepted by `parts_for`" holds. I recommend:

- **Shared fixture:** add one fixture file (for example `fixtures/materialization-paths.json`) listing `{path, accept}`. Have vitest run it against `safeRelativePath` and a Python unittest run it against `parts_for`. Any disagreement then fails CI on one side or the other.
- **Generated-path fixture:** run `capturePath` over hostile titles and write the results into a golden list that the Python test feeds to `parts_for`. Include at least:
  - NFD
  - 500 CJK characters
  - emoji ZWJ sequences
  - all-stripped punctuation (empty stem)
  - leading dots
  - trailing dots
  - lone surrogates
  - NBSP / U+2028
  - C1 controls
- **Self-check in `capturePath`:** for new paths, assert `safeRelativePath(generated)` so that a generator bug fails as a 500 in tests rather than producing a path the materializer later refuses.

## Out of scope but worth a follow-up

APFS is case-insensitive by default, so `Note.md` and `note.md` resolve to the same file. `parts_for` cannot catch this. The "never replaces a different existing note" rule has to be enforced at write time using the canonical id or frontmatter. Please confirm there is a test for that in the materializer.

Before deploying, run a read-only count of existing rows whose `obsidian_path` now fails `safeRelativePath`. That shows how many records will start returning 409 on overwrite.

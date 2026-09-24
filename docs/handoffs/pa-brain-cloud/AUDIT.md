# Independent integration review — 2026-09-23

Three actual Claude CLI invocations used `claude-opus-5-5`; every receipt's
`modelUsage` confirmed that model. Tools and slash commands were disabled.
The reviewer received source snippets/files, not production credentials or
article data. Raw prompts and JSON receipts remain outside Git.

1. Initial review found unresolved-delivery discard, mixed reader queue ordering,
   source/scope mapping and error handling issues. Fixed with immutable retry
   protection, common per-item ordering, canonical source checks and explicit
   error mappings. Added shared UUID collision guards and strict fence defaults.
2. Follow-up identified the unknown-outcome/definite-rejection deadlock. Added
   immutable negative receipts committed under account/advisory locks after the
   attempted mutation subtransaction rolls back. Both behavior and value callers
   consume the same event-bound rejection proof. Tested replay, old-client ID
   collision, terminal refusal and late retries.
3. Final bounded review found **no concrete P0/P1** in the submitted patch.
   Its privilege check was verified against earlier migration revocations; the
   integration now also explicitly revokes anonymous/authenticated execution and
   tests those grants. The private mutation helper cannot be called by service_role.

The first review incorrectly assumed current grant policy rows were immutable;
that assumption was corrected. Frozen source/outbox records remain immutable;
current policy rows intentionally track current authorization.

Residual P2 observations: oversized direct-RPC rejection payloads fail closed;
value-envelope validation failures retain ambiguous status for retry; generic
fallback recovery text is less specific than the durable rejection response.
None establishes cloud transport or end-to-end processing acceptance.

Verified locally: 4,940 web tests, production build, workspace CI and disposable
PostgreSQL integration. No production PA flags/database changed. Cloud model
credentials and cross-host automatic transport remain separate unfinished work.

## CI browser fixture correction — 2026-09-23

PR #47 remote Chromium checks exposed missing compile-time definitions for the
new public Brain feature flags in the standalone esbuild fixtures. Without Next
replacing those flags, the browser evaluated an undefined `process` object before
rendering the Reader. Both standalone fixtures now explicitly set the bridge
flags off, matching the retained canonical Reader scenario under test.
The digest and reader-status browser scripts pass at 390 px and 1440 px.
This does not enable any production bridge flags.

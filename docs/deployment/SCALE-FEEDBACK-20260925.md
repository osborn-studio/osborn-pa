# Pending feedback delivery for Brain scale-up

Source implementation, not a production activation record.

The worker-only `feedback_pending` action calls an additive service-role RPC,
resolves the owner from server credentials and accepts no caller scope, cursor
or limit. Each request returns at most 20 immutable unacknowledged decisions in
creation/event-ID order. Brain persists each event before the existing per-event
ACK. No original content or machine analysis is exported. Historical decisions
remain deliverable after article withdrawal, matching the previous protocol;
this is neither renewed processing consent nor automatic preference training.

Apply `20260925010000_brain_feedback_pending.sql` only through reviewed migration
and backup procedures, then deploy PA. Upgrade the Brain egress allowlist and
worker before enabling its `pending_feedback` configuration. Old worker requests
remain supported. Worker-only `feedback_replay` with a nullable UUID cursor also
replays acknowledged history without new ACKs, allowing old local backups to
recover missing events. Use one consumer per owner. Brain rotates replay every
fifth tick and resets its cursor after each sweep. Roll back Brain configuration before dropping the new RPC;
rollback retains feedback and receipt history. No production migration or feature
flag was applied by this workpack.

Verification: actual disposable local PostgreSQL migration twice, role denial,
1,000 synthetic jobs with 25 sparse events, 20-event page replay and ACK draining;
HTTP tests reject sessions and caller-selected owner/cursor. Node 22 web suite:
5,196 tests pass; production build passes. Default local Node 26 failed 13 existing
browser-storage fixture tests; the supported Node 22 suite passes unchanged.

Reader PR66 was independently deployed and verified before this workpack. That
publication does not imply pending-feedback support is already online. Three
human reading feedback loops and batch budget authorization remain outstanding.

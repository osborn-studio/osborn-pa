# 08 Security and Permissions

## Current Controls

- Page access uses Supabase Auth with server-refreshed session cookies and
  server-side `getUser()` validation.
- API access uses Bearer `INBOX_TOKEN`.
- `knowledge-save` validates request bodies through `@osborn-pa/sdk`.
- URL saves reject internal URLs through SSRF checks.
- Obsidian writes resolve paths under `OBSIDIAN_VAULT_PATH` and reject traversal.

## Sensitive Surfaces

- `INBOX_TOKEN`
- Supabase service-role key and OAuth provider client secrets
- Supabase URL and anon key
- OpenAI API key
- MiniMax API key and group ID
- Telegram bot token and chat ID
- Notion integration tokens
- Local Obsidian vault path

## CORS and Public Entry Points

`/api/knowledge-save` intentionally exposes CORS headers for capture clients.
This is acceptable only because Bearer auth is required.

## Required Hardening

- Ensure no production secrets are committed in scripts, archives, or docs.
- Decide whether `/api/obsidian-write/health` should remain public.
- Limit public bundle endpoints to static assets and health diagnostics.
- Treat browser extension storage as sensitive because it stores `INBOX_TOKEN`.
- Prefer short, explicit permissions for Chrome/Safari manifests.
- Keep `/api/life/links` and future Calendar/Goal write APIs behind bearer
  authentication.
- Keep `/api/life/priorities` behind session or bearer authentication because
  priority output reveals sensitive personal planning context.
- Bot access to Morning Focus or priority summaries must use the same command
  authentication path as other Life OS intents.
- Keep Vercel deployment attribution aligned with a GitHub/Vercel team member;
  otherwise production deploys can be blocked even when CI and builds pass.
- Do not expose local `.vercel/.env.*` values or production secrets in logs,
  docs, screenshots, or issue comments.

## Never Do

- Never embed production tokens in public documentation.
- Never let a clipper write directly to local vault paths.
- Never bypass Safari/iOS signing or browser safety barriers.
- Never rely on local vault state for canonical dedupe.
- Never grant broad GitHub workflow or Vercel permissions as a shortcut without
  documenting why the deployment path requires them.

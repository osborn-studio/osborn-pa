# Publishing the OSBORN PA agent plugins (owner runbook)

This directory is the **source of truth** for what gets published. Nothing here has been published: no GitHub repository exists, no npm package exists, and nothing below happens automatically. Every step in this runbook is **manual and requires the owner's approval**. Agents and CI must not perform them.

| Path | Goes to |
|---|---|
| `ops/plugins/osborn-pa/` | public glue repo, at `plugins/osborn-pa/` |
| `ops/plugins/marketplace.template.json` | public glue repo, as `.claude-plugin/marketplace.json` |
| `ops/plugins/public-repo-ci/validate.yml` | public glue repo, as `.github/workflows/validate.yml` |
| `packages/mcp-stdio/` | npm, as the stdio forwarder package |

The public repo and the npm package are glue only: configuration, skill text, and a protocol-agnostic forwarder. No PA source code, no secrets, no tokens (a test in this monorepo fails if a 43-character token-like string appears under `ops/plugins/` or `packages/mcp-stdio/`).

## 0. Decide names first (owner)

Placeholders in the tree today:

- GitHub repo: `osborn-pa-plugins` (marketplace name `osborn-pa-plugins`, plugin `osborn-pa`).
- npm package: `@osborn-pa/mcp`, command `osborn-pa-mcp`.

Renaming the npm package is a two-line change in `packages/mcp-stdio`: `"name"` in `package.json` and `PRODUCT_NAME` in `src/product.js` (a test fails if they disagree). Then search-and-replace the old name in `ops/plugins/osborn-pa/README.md` (the `npx` example) and in the spec/E2E docs. The npm scope (`@osborn-pa`) must be an npm organisation or user you control; otherwise publish under your own scope.

## 1. Create the public repository (manual)

1. On GitHub, create a **public** repository (placeholder: `osborn-pa-plugins`) under the account/org you choose. Add a licence of your choice (none is set in this tree; that is the owner's decision).
2. Clone it and copy the files:

   ```sh
   git clone <the new repo> && cd <the new repo>
   mkdir -p plugins .claude-plugin .github/workflows
   cp -R <monorepo>/ops/plugins/osborn-pa plugins/osborn-pa
   cp <monorepo>/ops/plugins/marketplace.template.json .claude-plugin/marketplace.json
   cp <monorepo>/ops/plugins/public-repo-ci/validate.yml .github/workflows/validate.yml
   ```

3. Edit `.claude-plugin/marketplace.json` (`name`, `owner`) and `plugins/osborn-pa/.claude-plugin/plugin.json` (`author`, add `repository`/`license` once decided). Do not add any token.
4. Run the CI check locally (the `grep` step of `validate.yml`) and commit.

### CI rule for public repos

Public glue repositories use **GitHub-hosted runners only** (`runs-on: ubuntu-latest`). Never use the self-hosted `dmserver` runners or the `vars.CI_RUNS_ON` switch used by the private monorepo: self-hosted runners must not execute code from a public repository's pull requests. The template workflow already follows this and has `permissions: contents: read`.

## 2. Publish the stdio forwarder to npm (manual)

Prerequisites: the final name is decided (step 0), you are logged in to the right npm account (`npm whoami`), and you have 2FA ready.

```sh
cd packages/mcp-stdio
npm test                                  # all green first
npm pack --dry-run                        # review the file list: only src/ and README.md
npm publish --access public --dry-run     # rehearsal
npm publish --access public               # the real, irreversible step (owner only)
```

Versions are immutable once published. Keep the package version aligned with the gateway's protocol (`2025-06-18` today) as noted in the spec; bump `version` before every publish.

## 3. After publishing

- Update the `npx` example and the marketplace commands in `plugins/osborn-pa/README.md` if names changed.
- Add the owner-approved public URLs to the `/settings/agents` page snippets (a code change in the monorepo, separate review).
- Run the manual acceptance checklist: `docs/superpowers/plans/2026-10-23-agent-gateway-gd-e2e.md`.

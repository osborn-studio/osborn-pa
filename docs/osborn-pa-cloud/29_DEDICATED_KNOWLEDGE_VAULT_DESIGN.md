# 29 Dedicated Knowledge Vault — `OSBORN/Knowledge` as its own Obsidian Vault

**Version:** 0.1.0
**Date:** 2026-05-16
**Status:** Approved (Osborn requested 2026-05-16)
**Related:** `15_CHANGELOG.md`, `16_LOCAL_FIRST_ARCHITECTURE.md` (§6),
`23_KNOWLEDGE_VAULT_BACKUP_DESIGN.md`,
`apps/web/scripts/sync-queue.mjs`,
`apps/web/scripts/knowledge-vault-backfill.mjs`,
`apps/web/lib/local/materializers.js`,
`apps/web/lib/local/vault-manifest.js`.

---

## 0. TL;DR

Today every OSBORN Markdown artefact lives in **one shared vault** at
`~/Documents/osborn-vault/`:

```
osborn-vault/
├─ 02-goals/
├─ 03-schedule/
├─ 05-knowledge/    ← Knowledge articles
└─ .knowledge-manifest.json
```

Osborn wants Knowledge to be its **own Obsidian Vault** under the
`OSBORN/` parent folder:

```
~/Documents/Obsidian/OSBORN/
├─ Personal/                  ← (existing osborn-vault, can keep its current name)
│   ├─ 02-goals/
│   ├─ 03-schedule/
│   └─ …
└─ Knowledge/                 ← NEW dedicated vault
    ├─ <slug>-<id>.md         ← article at root (no 05-knowledge/ prefix)
    ├─ <slug>-<id>.md
    └─ .knowledge-manifest.json
```

This PR adds the **plumbing** (env var + path policy + manifest
routing) so a second `KNOWLEDGE_VAULT_PATH` can take over Knowledge
writes. The Mac mini setup (creating the directory, adding to
Obsidian, configuring Obsidian Sync, setting the env var, running the
one-shot backfill) is documented step-by-step in this doc and the
CHANGELOG.

Backward-compatible: when `KNOWLEDGE_VAULT_PATH` is **not** set,
nothing changes — Knowledge still mirrors into
`osborn-vault/05-knowledge/`. The env-var flip is the trigger.

---

## 1. Why

Osborn's exact words (2026-05-16):

> *"请在 Obsidian 的 OSBORN 目录下新建一个名为'Knowledge'的 Vault，并将
> 所有文章同步过去。这项工作似乎一直未落实。"*

Two reasons a separate vault makes sense:

| Reason | Detail |
|---|---|
| **Distinct Obsidian Sync scope** | The Knowledge vault can be subscribed independently — e.g., on Osborn's reading-only iPad, Knowledge syncs while Goals stay private |
| **Faster Obsidian queries** | Dataview / graph view scoped to Knowledge alone, no goal/schedule noise |
| **Obsidian Sync 10-Vault budget** | Osborn purchased 100 GB / 10-vault plan (per ADR `22_SETTINGS_DROPDOWN_MENU_DESIGN.md`); a dedicated Knowledge vault uses 1 of those 10 |

The work is "未落实" because PR #11 (Knowledge vault backup) shipped
the materializer but kept everything inside the shared `osborn-vault`
under the `05-knowledge/` subdirectory. That covered the offline
mirror but not the topology Osborn wants.

---

## 2. Design

### 2.1 New env var

```
KNOWLEDGE_VAULT_PATH=~/Documents/Obsidian/OSBORN/Knowledge
```

Optional. When set:
- All Knowledge writes go into this vault instead of
  `osborn-vault/05-knowledge/`
- The `05-knowledge/` prefix is **stripped** from the canonical_path
  because the entire vault IS the knowledge surface
- The manifest (`.knowledge-manifest.json`) lives at this vault's root

When unset, behaviour is exactly today's — backward-compatible.

### 2.2 Path policy inside the dedicated vault

| `obsidian_path` from DB | Shared-vault path (legacy) | Dedicated-vault path (NEW) |
|---|---|---|
| `05-knowledge/foo-abc12345.md` | `osborn-vault/05-knowledge/foo-abc12345.md` | `Knowledge/foo-abc12345.md` |
| `05-knowledge/2026/foo-abc.md` | `osborn-vault/05-knowledge/2026/foo-abc.md` | `Knowledge/2026/foo-abc.md` |
| `null` (legacy row) | falls back to `05-knowledge/<slug>-<id>.md` | falls back to `<slug>-<id>.md` (root) |

Stripping rule:
```js
function stripKnowledgeFolderPrefix(p) {
  if (!p) return p;
  return p.replace(/^05-knowledge\//, '');
}
```

Manifest stores the **dedicated-vault path** when running in dedicated
mode, so subsequent runs read/write consistent state.

### 2.3 Helper changes — `apps/web/lib/local/materializers.js`

Add a `vault` option to `buildKnowledgeNote`:

```js
buildKnowledgeNote(row, { vault: 'shared' | 'dedicated' } = {})
```

Default is `'shared'` — existing call sites unchanged. When `dedicated`,
the fallback path strips the `05-knowledge/` prefix and existing
`obsidian_path` values are normalised the same way.

Also export `stripKnowledgeFolderPrefix(p)` for direct use in scripts.

### 2.4 `sync-queue.mjs` changes

The `getContext()` accumulator now exposes a `KNOWLEDGE_VAULT`:

```js
const KNOWLEDGE_VAULT = process.env.KNOWLEDGE_VAULT_PATH || null;
_ctx = { VAULT, KNOWLEDGE_VAULT, ATTACH_DIR, SB_URL, SB_KEY, sb };
```

The existing `materializeKnowledge()` chooses the vault:

```js
const targetVault = KNOWLEDGE_VAULT || VAULT;
const vaultMode = KNOWLEDGE_VAULT ? 'dedicated' : 'shared';

for (const row of rows) {
  const note = buildKnowledgeNote(row, { vault: vaultMode });
  await writeNoteIdempotent(note, { vaultOverride: targetVault });
  // manifest also uses targetVault path
}
```

`writeNoteIdempotent` gets a `{ vaultOverride }` option so it doesn't
have to be split. Goals + schedule keep using the default `VAULT`.

### 2.5 `knowledge-vault-backfill.mjs` changes

Same env-aware behaviour. The existing `--vault=<path>` flag still
overrides explicitly. The default logic becomes:

```
target vault = --vault flag > KNOWLEDGE_VAULT_PATH > OBSIDIAN_VAULT_PATH
vault mode   = --vault flag set ? 'dedicated' (assume dedicated) :
                 KNOWLEDGE_VAULT_PATH ? 'dedicated' : 'shared'
```

So `node scripts/knowledge-vault-backfill.mjs` "just works" after the
user sets `KNOWLEDGE_VAULT_PATH` in `.env.local`.

### 2.6 Manifest

`vault-manifest.js` already takes the vault root as a parameter. No
code change. Each vault gets its own `.knowledge-manifest.json` at its
own root. The dot prefix continues to hide it from Obsidian.

---

## 3. Mac mini setup (one-time, by Osborn)

Step-by-step runbook:

### Step 1 — Create the directory

```bash
mkdir -p ~/Documents/Obsidian/OSBORN/Knowledge
```

### Step 2 — Add as a new Obsidian vault

1. Open Obsidian
2. Click the vault switcher (bottom-left) → **Open another vault**
3. **Open folder as vault** → choose `~/Documents/Obsidian/OSBORN/Knowledge`
4. The vault opens (empty)

### Step 3 — Enable Obsidian Sync for this vault

1. In the new Knowledge vault: Settings → Core plugins → **Sync** (toggle on)
2. Settings → Sync → **Create new remote vault** → name it `OSBORN-Knowledge` (any name)
3. Wait for first sync to register

### Step 4 — Set env var on Mac mini

Edit `~/path/to/osborn-pa/apps/web/.env.local`:

```bash
KNOWLEDGE_VAULT_PATH=~/Documents/Obsidian/OSBORN/Knowledge
```

(Do NOT touch `OBSIDIAN_VAULT_PATH` — goals/schedule continue to use
that for the existing `osborn-vault`.)

### Step 5 — Run the one-shot backfill

```bash
cd ~/path/to/osborn-pa
git pull origin main
cd apps/web

# Preview first — see what would write to the new vault
node scripts/knowledge-vault-backfill.mjs --dry-run

# Real run
node scripts/knowledge-vault-backfill.mjs

# Verify
cat ~/Documents/Obsidian/OSBORN/Knowledge/.knowledge-manifest.json | jq '.stats'
ls ~/Documents/Obsidian/OSBORN/Knowledge/*.md | wc -l
```

### Step 6 — Restart cron (so future articles also land in the new vault)

The `sync-queue.mjs` launchd job picks up env on next tick (5 min). No
restart strictly needed, but a manual run verifies:

```bash
node scripts/sync-queue.mjs
```

### Step 7 — (Optional) Subscribe Knowledge vault on iPad / iPhone

Open Obsidian on each device → Sync → **Subscribe to existing remote
vault** → select `OSBORN-Knowledge`. Knowledge is now offline-readable
on every device.

### Step 8 — (Later, after verification) Decommission the old subdir

After confirming the new vault has everything (`rows_in_cloud ===
rows_mirrored` in the manifest), you can optionally archive the old
`osborn-vault/05-knowledge/` directory:

```bash
mv ~/Documents/osborn-vault/05-knowledge ~/Documents/osborn-vault/_archived-05-knowledge-2026-05-16
```

(Not done in this PR — leave it for the user to decide when they trust
the new vault.)

---

## 4. Test plan

New `apps/web/__tests__/dedicated-knowledge-vault.test.js`:

| Group | Assertions |
|---|---|
| `stripKnowledgeFolderPrefix` | `05-knowledge/foo.md` → `foo.md`; `05-knowledge/2026/foo.md` → `2026/foo.md`; `goals/x.md` → `goals/x.md` (unchanged); null/undefined safe |
| `buildKnowledgeNote(row, {vault:'dedicated'})` | obsidian_path `05-knowledge/foo-abc.md` produces canonical_path `foo-abc.md`; null obsidian_path produces `<slug>-<id>.md` (no folder); content body unchanged |
| `buildKnowledgeNote(row, {vault:'shared'})` (default) | Behaviour identical to before — backward compat |
| `sync-queue.mjs` structural | `getContext()` exposes `KNOWLEDGE_VAULT` from env; `materializeKnowledge` uses dedicated mode when KNOWLEDGE_VAULT set; `writeNoteIdempotent` accepts vaultOverride |
| `knowledge-vault-backfill.mjs` structural | Reads `KNOWLEDGE_VAULT_PATH` env; reports which mode + vault it's using; default --vault flag honours env |

### Manual verification (post-deploy, on Mac mini)

1. Set `KNOWLEDGE_VAULT_PATH` in `.env.local`
2. `node scripts/knowledge-vault-backfill.mjs --dry-run` — preview shows new paths (no `05-knowledge/` prefix)
3. Real run → Knowledge vault populates with 174 .md files at root
4. Subscribe new vault on iPad → 174 articles available offline
5. Clip a new article via Safari clipper → after 5 min, appears in new vault (cron picked up the env var)
6. `osborn-vault/05-knowledge/` stops accumulating new files (existing files stay until manual cleanup)

---

## 5. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Env var typo → both vaults receive writes | We pick ONE vault per run based on env presence, not both. If typo'd path doesn't exist, backfill aborts with clear error. |
| Old `05-knowledge/` directory still exists during transition | Acceptable; it's a transitional duplicate. User decides when to remove. The new manifest doesn't track those files. |
| Obsidian Sync conflict — same article in two vaults | Only happens if user manually copies files. Backfill never touches old vault paths in dedicated mode. |
| iPad subscribes BOTH vaults → sees old + new copies | The user must subscribe ONLY the new Knowledge vault (or unsubscribe `05-knowledge/` after switch). Documented in Step 8. |
| Cron picks up new env mid-run | `getContext()` caches `_ctx` per process; the next tick (5 min later) picks up the new env. No mid-run corruption. |
| Manifest version mismatch between vaults | Each vault has its own `.knowledge-manifest.json` v1; they're independent. No cross-talk. |

---

## 6. Rollback

`unset KNOWLEDGE_VAULT_PATH` in `.env.local`, restart cron — Knowledge
writes flow back to `osborn-vault/05-knowledge/`. The new vault's files
stay where they are; they just stop receiving new updates from the
cron. The user can re-set the env var at any time to resume.

`git revert <merge>` reverts the code change. The behaviour is
identical to today's — the env var has no effect because no code reads
it. New vault files stay where they are; cron writes only to the
shared vault again.

---

## 7. Out of scope

- A second-vault for Goals or Schedule (only Knowledge gets one for now)
- Auto-creating the directory or auto-subscribing Obsidian Sync on Mac mini
- Migration of existing local edits in `osborn-vault/05-knowledge/`
  into the new vault — backfill regenerates from canonical Supabase
  source; if Osborn has hand-edits in the old vault that haven't been
  pushed back to cloud via Phase F reverse-flow, those edits stay in
  the old location until manually copied
- Per-article tag-folder organisation inside the new Knowledge vault
  (flat at root for v1; user can reorganise via Obsidian later)
- Image attachments path — `_attachments/` continues to live in the
  shared `osborn-vault` for now (handled by Mac mini worker on the
  same `ATTACH_DIR`); future PR could co-locate with Knowledge vault
- Auto-cleanup of `osborn-vault/05-knowledge/` after migration — user
  controls when to archive

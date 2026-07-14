# osstack and Private Hub Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a CLI-first, auditable foundation that registers external capability candidates and publishes Hub-managed capabilities as immutable, organization-owned releases recorded in the osstack loop and proof pack.

**Architecture:** osbornhub owns the open package contract, candidate registry, release gates, immutable package identity, and distribution metadata. osstack remains an optional but deeply integrated factory: it registers candidates, runs delivery verification, invokes Hub publication, and records the resulting release identity in loop evidence. Working source remains authoritative in its project repository; Hub becomes authoritative only for released artifacts.

**Tech Stack:** TypeScript ESM, pnpm monorepo, Zod, Vitest, Node.js ESM tooling, Node test runner, Git, existing osstack loop/proof packages, existing osbornhub manifest/score/package tooling.

---

## Workspace Roots and Scope

This is a coordinated two-repository plan.

- osstack root: `/Users/gilbertchen/Documents/CODE/agentsteam/osstack`
- Hub root: `/Users/gilbertchen/Documents/CODE/osborn-studio-skill-hub`
- Coordination design and plan: `/Users/gilbertchen/Documents/CODE/osborn-pa/docs/superpowers/`

Execute each repository task in an isolated worktree based on its current reviewed branch. Both repositories currently contain unrelated local changes; implementation must preserve them and must not stage them accidentally.

This increment provides local and private-repository foundations. It does not build SaaS organization authentication, subscription billing, Model Studio, public marketplace discovery, a graphical osstack dashboard, or a generic promotion engine that imports arbitrary external Candidate source into Hub-managed source. Candidate registration and managed-asset publication are deliberately separate gates in this increment.

## File Map

### osbornhub new files

- `contracts/hub-package-v1.schema.json`: public JSON Schema for immutable release envelopes.
- `contracts/examples/team-skill-package.json`: positive interoperability vector.
- `contracts/examples/client-restricted-package.json`: client-rights vector.
- `tooling/package_contract.mjs`: deterministic validator/normalizer.
- `tooling/package_contract.test.mjs`: contract tests.
- `tooling/register_candidate.mjs`: external-source candidate registry CLI.
- `tooling/register_candidate.test.mjs`: candidate idempotency and rights tests.
- `tooling/lib/immutable_package.mjs`: atomic immutable package writer.
- `tooling/immutable_package.test.mjs`: checksum/idempotency/conflict tests.
- `intake/candidates/.gitkeep`: candidate metadata root.

### osbornhub modified files

- `templates/manifest/skill.example.json`: optional ownership and namespace metadata.
- `tooling/_lib.mjs`: ownership defaults and namespace helpers.
- `tooling/validate_skill.mjs`: validate optional ownership without invalidating existing assets.
- `tooling/package_skill.mjs`: emit v1 immutable release envelopes.
- `tooling/build_catalog.mjs`: include namespace, ownership, and release identity.
- `tooling/osstack_publish.mjs`: return release ID, digest, namespace, and package path.
- `tooling/osstack_publish.test.mjs`: additive publish-contract tests.
- `package.json`: contract, candidate, and package verification scripts.
- `README.md`: open publishing and Private Hub usage.

### osstack new files

- `packages/contracts/src/hub-package.ts`: typed mirror and runtime validator for the Hub v1 contract.
- `packages/contracts/src/hub-package.test.ts`: interoperability vectors and invalid cases.
- `packages/cli/src/hub-cli.ts`: `osstack hub candidate` and `osstack hub publish` command handler.
- `packages/cli/src/hub-cli.test.ts`: CLI behavior and JSON output tests.
- `test-vectors/hub-package/team-skill-package.json`: local compatibility vector copied from the released Hub contract version.

### osstack modified files

- `packages/contracts/src/index.ts`: export Hub contract types.
- `packages/loop/src/publisher.ts`: parse additive immutable-release fields.
- `packages/loop/src/publisher.test.ts`: publish compatibility and release identity tests.
- `packages/loop/src/types.ts`: durable publish evidence in completed tasks and loop events.
- `packages/loop/src/loop-engine.ts`: attach publish evidence after verification.
- `packages/loop/src/loop-engine.test.ts`: successful/blocked publish state tests.
- `packages/loop/src/report.ts`: render release identity and gate result.
- `packages/loop/src/report.test.ts`: report evidence assertions.
- `packages/cli/src/bin.ts`: route the new `hub` command and help text.
- `docs/specs/OSSTACK_RUN_SPEC_V1.md`: publish evidence clauses.
- `docs/product/06_SKILLS_AND_AGENT_REGISTRY.md`: factory/registry boundary.

## Task 1: Define the Open Hub Package Contract

**Repository:** osbornhub

**Files:**
- Create: `contracts/hub-package-v1.schema.json`
- Create: `contracts/examples/team-skill-package.json`
- Create: `contracts/examples/client-restricted-package.json`
- Create: `tooling/package_contract.mjs`
- Create: `tooling/package_contract.test.mjs`
- Modify: `package.json`

- [ ] **Step 1: Write failing validator tests**

```js
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateHubPackage } from "./package_contract.mjs";

const vector = JSON.parse(readFileSync("contracts/examples/team-skill-package.json", "utf8"));

describe("Hub Package v1", () => {
  it("accepts an immutable team Skill release", () => {
    assert.equal(validateHubPackage(vector).kind, "osbornhub.package");
  });

  it("requires source commit, rights, evidence, and file checksums", () => {
    const invalid = structuredClone(vector);
    delete invalid.source.commit;
    assert.throws(() => validateHubPackage(invalid), /source.commit/);
  });

  it("requires client restrictions for client-owned packages", () => {
    const invalid = structuredClone(vector);
    invalid.rights.reuse_scope = "client";
    invalid.rights.client_restrictions = [];
    assert.throws(() => validateHubPackage(invalid), /client_restrictions/);
  });
});
```

- [ ] **Step 2: Run and verify failure**

Run: `npm test -- --test-name-pattern="Hub Package v1"`

Expected: FAIL because the validator and vectors do not exist.

- [ ] **Step 3: Add the contract schema**

The JSON Schema requires this shape:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://osbornhub.com/contracts/hub-package-v1.schema.json",
  "title": "Osborn Hub Package v1",
  "type": "object",
  "required": ["schema_version", "kind", "release_id", "asset", "namespace", "source", "rights", "runtime", "evidence", "files", "release"],
  "properties": {
    "schema_version": { "const": "1.0" },
    "kind": { "const": "osbornhub.package" },
    "release_id": { "type": "string", "minLength": 3 },
    "asset": {
      "type": "object",
      "required": ["type", "id", "version"],
      "properties": {
        "type": { "enum": ["skill", "agent", "pack"] },
        "id": { "type": "string", "pattern": "^[a-z0-9][a-z0-9._-]+$" },
        "version": { "type": "string", "pattern": "^[0-9]+\\.[0-9]+\\.[0-9]+(?:-[a-z0-9.-]+)?$" }
      },
      "additionalProperties": false
    },
    "namespace": {
      "type": "object",
      "required": ["kind", "id"],
      "properties": {
        "kind": { "enum": ["personal", "organization"] },
        "id": { "type": "string", "pattern": "^[a-z0-9][a-z0-9-]+$" }
      },
      "additionalProperties": false
    },
    "source": {
      "type": "object",
      "required": ["repository", "commit", "path"],
      "properties": {
        "repository": { "type": "string", "minLength": 1 },
        "commit": { "type": "string", "minLength": 7 },
        "path": { "type": "string", "minLength": 1 }
      }
    },
    "rights": {
      "type": "object",
      "required": ["owner", "reuse_scope", "data_classification", "client_restrictions", "redaction_review"],
      "properties": {
        "owner": { "type": "string", "minLength": 1 },
        "reuse_scope": { "enum": ["personal", "team", "client", "commercial"] },
        "data_classification": { "enum": ["public", "internal", "confidential", "restricted"] },
        "client_restrictions": { "type": "array", "items": { "type": "string" } },
        "redaction_review": { "enum": ["not_required", "passed", "failed"] }
      }
    },
    "runtime": { "type": "object" },
    "evidence": {
      "type": "object",
      "required": ["evals", "security_review", "provenance"],
      "properties": {
        "evals": { "type": "string", "minLength": 1 },
        "security_review": { "type": "string", "minLength": 1 },
        "provenance": { "type": "string", "minLength": 1 }
      }
    },
    "files": {
      "type": "array",
      "minItems": 1,
      "items": {
        "type": "object",
        "required": ["path", "sha256", "bytes"],
        "properties": {
          "path": { "type": "string", "minLength": 1 },
          "sha256": { "type": "string", "pattern": "^[a-f0-9]{64}$" },
          "bytes": { "type": "integer", "minimum": 0 }
        }
      }
    },
    "release": {
      "type": "object",
      "required": ["gate", "digest", "created_at"],
      "properties": {
        "gate": { "enum": ["draft", "team", "client", "commercial", "embedded"] },
        "digest": { "type": "string", "pattern": "^sha256:[a-f0-9]{64}$" },
        "created_at": { "type": "string", "format": "date-time" }
      }
    }
  }
}
```

- [ ] **Step 4: Implement deterministic validation**

`validateHubPackage(value)` checks the required shape without adding a runtime dependency. It rejects unknown asset types, invalid semantic versions, missing checksums, duplicate file paths, a release digest without `sha256:`, and `reuse_scope: "client"` without at least one client restriction. It returns a normalized plain object and never mutates its input.

- [ ] **Step 5: Add canonical examples and scripts**

The team vector uses `namespace: { "kind": "organization", "id": "osborn" }`, `rights.reuse_scope: "team"`, and three evidence paths. The client vector uses `reuse_scope: "client"`, `data_classification: "confidential"`, and a non-empty restriction list.

Add scripts:

```json
{
  "contract:test": "node --test tooling/package_contract.test.mjs",
  "contract:check": "node tooling/package_contract.mjs contracts/examples/team-skill-package.json"
}
```

- [ ] **Step 6: Run tests and commit**

Run: `npm run contract:test && npm run contract:check`

Expected: PASS and print `valid osbornhub.package 1.0`.

```bash
git add contracts tooling/package_contract.mjs tooling/package_contract.test.mjs package.json
git commit -m "feat(contract): define open Hub package v1"
```

## Task 2: Add Candidate Registration Without Copying Working Source

**Repository:** osbornhub

**Files:**
- Create: `tooling/register_candidate.mjs`
- Create: `tooling/register_candidate.test.mjs`
- Create: `intake/candidates/.gitkeep`
- Modify: `package.json`

- [ ] **Step 1: Write failing candidate tests**

```js
it("registers an external source reference instead of copying source", async () => {
  const result = await registerCandidate({
    assetType: "skill",
    id: "research.alpha-brief",
    version: "0.1.0",
    namespace: { kind: "organization", id: "acme-ai" },
    source: { repository: "git@example.com:acme/project.git", commit: "abc123456", path: "skills/alpha-brief" },
    rights: { owner: "acme-ai", reuse_scope: "team", data_classification: "internal", client_restrictions: [], redaction_review: "not_required" },
  }, { root: tempRoot, now: () => "2026-07-14T00:00:00.000Z" });
  assert.equal(result.status, "registered");
  assert.equal(existsSync(join(result.path, "SKILL.md")), false);
});

it("is idempotent for namespace id version and source commit", async () => {
  const first = await registerCandidate(input, deps);
  const second = await registerCandidate(input, deps);
  assert.equal(second.status, "existing");
  assert.equal(second.candidate_id, first.candidate_id);
});
```

- [ ] **Step 2: Run and verify failure**

Run: `node --test tooling/register_candidate.test.mjs`

Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement candidate identity and storage**

Candidate ID is deterministic:

```js
export function candidateId(input) {
  const seed = [input.namespace.kind, input.namespace.id, input.assetType, input.id, input.version, input.source.commit].join(":");
  return `candidate_${createHash("sha256").update(seed).digest("hex").slice(0, 16)}`;
}
```

Write one metadata file to `intake/candidates/<candidate_id>.json` using exclusive create. Store asset identity, namespace, source reference, rights, `status: "candidate"`, and `registered_at`. Never copy project files into `intake/`.

- [ ] **Step 4: Add the CLI contract**

Support:

```bash
node tooling/register_candidate.mjs \
  --type skill \
  --id research.alpha-brief \
  --version 0.1.0 \
  --namespace organization/acme-ai \
  --source-repository git@example.com:acme/project.git \
  --source-commit abc123456 \
  --source-path skills/alpha-brief \
  --owner acme-ai \
  --reuse-scope team \
  --data-classification internal \
  --json
```

JSON output includes `contract: "1.0"`, `status`, `candidate_id`, and relative metadata path. Missing client restrictions with client scope exits 2.

- [ ] **Step 5: Run tests and commit**

Run: `node --test tooling/register_candidate.test.mjs`

Expected: PASS.

```bash
git add tooling/register_candidate.mjs tooling/register_candidate.test.mjs intake/candidates/.gitkeep package.json
git commit -m "feat(intake): register external capability candidates"
```

## Task 3: Produce Atomic Immutable Release Packages

**Repository:** osbornhub

**Files:**
- Create: `tooling/lib/immutable_package.mjs`
- Create: `tooling/immutable_package.test.mjs`
- Modify: `tooling/package_skill.mjs`
- Modify: `templates/manifest/skill.example.json`
- Modify: `tooling/_lib.mjs`
- Modify: `tooling/validate_skill.mjs`

- [ ] **Step 1: Write failing immutability tests**

```js
it("writes the same package idempotently", async () => {
  const first = await writeImmutablePackage(input, deps);
  const second = await writeImmutablePackage(input, deps);
  assert.equal(first.status, "created");
  assert.equal(second.status, "existing");
  assert.equal(second.digest, first.digest);
});

it("refuses different bytes for an existing namespace id version", async () => {
  await writeImmutablePackage(input, deps);
  await assert.rejects(
    writeImmutablePackage({ ...input, files: [{ path: "SKILL.md", content: "changed" }] }, deps),
    /immutable release conflict/,
  );
});
```

- [ ] **Step 2: Run and verify failure**

Run: `node --test tooling/immutable_package.test.mjs`

Expected: FAIL with module-not-found.

- [ ] **Step 3: Implement atomic release writing**

`writeImmutablePackage`:

1. Sorts files by path.
2. Computes per-file SHA-256 and byte count.
3. Computes release digest from canonical JSON of identity plus file checksums.
4. Writes to `dist/.staging/<release_id>-<pid>`.
5. Validates `package.json` through `validateHubPackage`.
6. Renames atomically to `dist/packages/<namespace-kind>__<namespace-id>/<asset-id>/<version>`.
7. Returns `existing` only if the stored digest matches.
8. Throws before mutation if the path exists with a different digest.

- [ ] **Step 4: Add optional ownership defaults without migrating every Skill**

Extend the manifest template with:

```json
"ownership": {
  "namespace": { "kind": "organization", "id": "osborn" },
  "owner": "osborn",
  "reuse_scope": "team",
  "data_classification": "internal",
  "client_restrictions": [],
  "redaction_review": "not_required"
}
```

`ownershipForManifest(manifest)` supplies those values when old manifests omit them. `validate_skill.mjs` validates ownership when present but leaves existing assets valid.

- [ ] **Step 5: Refactor `package_skill.mjs` to use the immutable writer**

Keep its CLI `node tooling/package_skill.mjs <skill-id>`. It reads the Git remote and exact HEAD commit, excludes `release/` from distributed files, includes evidence paths in the package envelope, and prints JSON when `--json` is supplied:

```json
{
  "status": "created",
  "release_id": "organization__osborn/research.alpha-brief@0.1.0",
  "digest": "sha256:...",
  "package_path": "dist/packages/organization__osborn/research.alpha-brief/0.1.0"
}
```

- [ ] **Step 6: Run tests and package one fixture Skill**

Run:

```bash
node --test tooling/immutable_package.test.mjs
node tooling/package_skill.mjs finance.portfolio-pdf-report --json
node tooling/package_skill.mjs finance.portfolio-pdf-report --json
```

Expected: first package result is `created` or `existing`; second is `existing` with the same digest.

- [ ] **Step 7: Commit**

```bash
git add tooling/lib/immutable_package.mjs tooling/immutable_package.test.mjs tooling/package_skill.mjs templates/manifest/skill.example.json tooling/_lib.mjs tooling/validate_skill.mjs
git commit -m "feat(package): create immutable namespaced Hub releases"
```

## Task 4: Add Namespace and Rights to the Catalog

**Repository:** osbornhub

**Files:**
- Modify: `tooling/build_catalog.mjs`
- Modify: `tooling/build_store.mjs`
- Create: `tooling/build_catalog.test.mjs`

- [ ] **Step 1: Write a failing catalog projection test**

```js
it("projects namespace and rights without leaking client restrictions publicly", () => {
  const publicEntry = projectCatalogEntry(skill, { audience: "public" });
  assert.deepEqual(publicEntry.namespace, { kind: "organization", id: "osborn" });
  assert.equal(publicEntry.rights.reuse_scope, "client");
  assert.equal("client_restrictions" in publicEntry.rights, false);

  const privateEntry = projectCatalogEntry(skill, { audience: "owner" });
  assert.deepEqual(privateEntry.rights.client_restrictions, ["client-a-only"]);
});
```

- [ ] **Step 2: Run and verify failure**

Run: `node --test tooling/build_catalog.test.mjs`

Expected: FAIL because the projection helper does not exist.

- [ ] **Step 3: Implement audience-aware catalog entries**

Every catalog entry includes namespace, owner, reuse scope, data classification, release gate, version, and latest immutable release ID/digest when packaged. Public output excludes client restriction text and private source paths. Owner output retains them.

- [ ] **Step 4: Keep Store behavior compatible**

Update Store filters to accept missing namespace from old generated catalogs and render `organization/osborn` as the default. Do not add organization administration UI in this increment.

- [ ] **Step 5: Run Hub checks and commit**

Run: `npm test && npm run check`

Expected: tests PASS; catalog and Store build complete.

```bash
git add tooling/build_catalog.mjs tooling/build_store.mjs tooling/build_catalog.test.mjs
git commit -m "feat(catalog): expose namespace and release governance"
```

## Task 5: Return Immutable Release Evidence From Hub Publication

**Repository:** osbornhub

**Files:**
- Modify: `tooling/osstack_publish.mjs`
- Modify: `tooling/osstack_publish.test.mjs`

- [ ] **Step 1: Extend the failing publish assertion**

```js
assert.match(result.releaseId, /^organization__osborn\//);
assert.match(result.digest, /^sha256:[a-f0-9]{64}$/);
assert.equal(result.namespace, "organization/osborn");
assert.match(result.packagePath, /^dist\/packages\//);
```

Also assert blocked, busy, and error results omit release identity rather than inventing it.

- [ ] **Step 2: Run and verify failure**

Run: `node --test tooling/osstack_publish.test.mjs`

Expected: FAIL on missing immutable release fields.

- [ ] **Step 3: Package after gates and before deployment**

Change the injected `promote` result to include package evidence:

```js
{
  ok: true,
  score: 92,
  committed: false,
  releaseId: "organization__osborn/signals.group-effect-ledger@0.1.0",
  digest: "sha256:...",
  namespace: "organization/osborn",
  packagePath: "dist/packages/organization__osborn/signals.group-effect-ledger/0.1.0"
}
```

Run validation, scoring, catalog build, and immutable packaging before any remote deployment. Keep `contract: "1.0"` and all existing response fields. Add `releaseId`, `digest`, `namespace`, and `packagePath` only on a successful release.

- [ ] **Step 4: Stop publication from staging unrelated files**

The publish command may stage only the selected Skill, its generated catalog entry, and its immutable package metadata when package artifacts are tracked. It must return a clean error when unrelated managed paths are dirty. Preserve the existing lock, secret redaction, busy retry contract, and deploy-surface behavior.

- [ ] **Step 5: Run tests and commit**

Run: `npm test`

Expected: all Hub tests PASS.

```bash
git add tooling/osstack_publish.mjs tooling/osstack_publish.test.mjs
git commit -m "feat(publish): return immutable Hub release evidence"
```

## Task 6: Add the Hub Contract to osstack

**Repository:** osstack

**Files:**
- Create: `packages/contracts/src/hub-package.ts`
- Create: `packages/contracts/src/hub-package.test.ts`
- Create: `test-vectors/hub-package/team-skill-package.json`
- Modify: `packages/contracts/src/index.ts`

- [ ] **Step 1: Write failing interoperability tests**

```ts
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { HubPackage, parseHubPackage } from "./hub-package.js";

it("parses the released Hub v1 vector", async () => {
  const vector = JSON.parse(await readFile("test-vectors/hub-package/team-skill-package.json", "utf8"));
  const parsed = parseHubPackage(vector);
  expect(parsed).toMatchObject({ schema_version: "1.0", kind: "osbornhub.package" });
});

it("rejects packages with no immutable digest", () => {
  expect(() => HubPackage.parse({})).toThrow();
});
```

- [ ] **Step 2: Run and verify failure**

Run: `pnpm --filter @osstack/contracts test`

Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement the Zod mirror**

```ts
export const HubPackage = z.object({
  schema_version: z.literal("1.0"),
  kind: z.literal("osbornhub.package"),
  release_id: z.string().min(3),
  asset: z.object({ type: z.enum(["skill", "agent", "pack"]), id: z.string().min(2), version: z.string().min(5) }),
  namespace: z.object({ kind: z.enum(["personal", "organization"]), id: z.string().min(1) }),
  source: z.object({ repository: z.string().min(1), commit: z.string().min(7), path: z.string().min(1) }),
  rights: z.object({
    owner: z.string().min(1),
    reuse_scope: z.enum(["personal", "team", "client", "commercial"]),
    data_classification: z.enum(["public", "internal", "confidential", "restricted"]),
    client_restrictions: z.array(z.string()),
    redaction_review: z.enum(["not_required", "passed", "failed"]),
  }),
  runtime: z.record(z.unknown()),
  evidence: z.object({ evals: z.string(), security_review: z.string(), provenance: z.string() }),
  files: z.array(z.object({ path: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/), bytes: z.number().int().nonnegative() })).min(1),
  release: z.object({ gate: z.enum(["draft", "team", "client", "commercial", "embedded"]), digest: z.string().regex(/^sha256:[a-f0-9]{64}$/), created_at: z.string() }),
});

export type HubPackage = z.infer<typeof HubPackage>;
export const parseHubPackage = (value: unknown): HubPackage => HubPackage.parse(value);
```

- [ ] **Step 4: Run package tests, typecheck, and commit**

Run:

```bash
pnpm --filter @osstack/contracts test
pnpm --filter @osstack/contracts typecheck
```

Expected: PASS.

```bash
git add packages/contracts/src/hub-package.ts packages/contracts/src/hub-package.test.ts packages/contracts/src/index.ts test-vectors/hub-package/team-skill-package.json
git commit -m "feat(contracts): consume Hub package v1"
```

## Task 7: Persist Hub Publication in Loop Evidence

**Repository:** osstack

**Files:**
- Modify: `packages/loop/src/publisher.ts`
- Modify: `packages/loop/src/publisher.test.ts`
- Modify: `packages/loop/src/types.ts`
- Modify: `packages/loop/src/loop-engine.ts`
- Modify: `packages/loop/src/loop-engine.test.ts`
- Modify: `packages/loop/src/report.ts`
- Modify: `packages/loop/src/report.test.ts`

- [ ] **Step 1: Add failing publisher-contract assertions**

Extend the existing valid JSON fixture with:

```ts
releaseId: "organization__osborn/signals.group-effect-ledger@0.1.0",
digest: `sha256:${"a".repeat(64)}`,
namespace: "organization/osborn",
packagePath: "dist/packages/organization__osborn/signals.group-effect-ledger/0.1.0",
```

Assert `parsePublishResult` preserves these fields and malformed digests fail validation.

- [ ] **Step 2: Run and verify failure**

Run: `pnpm --filter @osstack/loop test -- publisher`

Expected: FAIL on stripped or unvalidated fields.

- [ ] **Step 3: Add durable publish evidence types**

```ts
export const PublishedAssetEvidence = z.object({
  status: z.enum(["published", "blocked", "error"]),
  asset_id: z.string(),
  gate: z.enum(["team", "client", "commercial"]),
  release_id: z.string().optional(),
  digest: z.string().regex(/^sha256:[a-f0-9]{64}$/).optional(),
  namespace: z.string().optional(),
  package_path: z.string().optional(),
  reasons: z.array(z.string()).default([]),
});
```

Add optional `published_asset` to `CompletedTask`. Add event type `loop.skill.release_recorded` without removing existing `loop.skill.published` and `loop.skill.publish_blocked`.

- [ ] **Step 4: Attach evidence only after verify succeeds**

When `publishAfterVerify` returns `published`, map the Hub response into `CompletedTask.published_asset`, emit `loop.skill.release_recorded`, and append a decision containing release ID and digest. Blocked/error results record status and reasons but never release ID or digest.

- [ ] **Step 5: Render publication in reports**

Add a `Published Assets` table with task, asset, status, gate, namespace, release ID, digest, and reasons. Render `unknown` when evidence is absent; never infer a release from a task capability alone.

- [ ] **Step 6: Run loop tests and commit**

Run:

```bash
pnpm --filter @osstack/loop test
pnpm --filter @osstack/loop typecheck
```

Expected: PASS, including existing publish retry and block behavior.

```bash
git add packages/loop/src/publisher.ts packages/loop/src/publisher.test.ts packages/loop/src/types.ts packages/loop/src/loop-engine.ts packages/loop/src/loop-engine.test.ts packages/loop/src/report.ts packages/loop/src/report.test.ts
git commit -m "feat(loop): persist immutable Hub release evidence"
```

## Task 8: Add CLI-First Candidate and Publish Commands

**Repository:** osstack

**Files:**
- Create: `packages/cli/src/hub-cli.ts`
- Create: `packages/cli/src/hub-cli.test.ts`
- Modify: `packages/cli/src/bin.ts`

- [ ] **Step 1: Write failing CLI tests**

```ts
it("registers a candidate through the configured Hub root", async () => {
  const result = await handleHubCommand(["candidate", "./skills/alpha", "--namespace", "organization/acme", "--json"], deps);
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ status: "registered" });
});

it("publishes and prints immutable release identity", async () => {
  const result = await handleHubCommand(["publish", "research.alpha", "--gate", "team", "--json"], deps);
  expect(JSON.parse(result.stdout)).toMatchObject({ status: "published", namespace: "organization/acme" });
});
```

- [ ] **Step 2: Run and verify failure**

Run: `pnpm --filter @osstack/cli test -- hub-cli`

Expected: FAIL with module-not-found.

- [ ] **Step 3: Implement the CLI adapter**

`handleHubCommand` resolves Hub tooling from `OSSTACK_HUB_ROOT`, falling back to `HUB_ROOT`. It invokes Node with argument arrays, never shell strings. It supports:

```text
osstack hub candidate <asset-path> --namespace organization/<id> --reuse-scope team --json
osstack hub publish <asset-id> --gate team --surfaces api --json
```

Candidate mode resolves source repository, exact HEAD commit, and repository-relative path from the provided asset path. It refuses a dirty source path unless `--allow-dirty` is supplied; allowed dirty registration records `source_dirty: true` and cannot pass client/commercial gates.

- [ ] **Step 4: Route commands and update help**

In `bin.ts`, route `cmd === "hub"` to `handleHubCommand(args.slice(1), deps)`. Add concise English and Chinese help under capability governance. Do not add dashboard routes.

- [ ] **Step 5: Run CLI tests and typecheck**

Run:

```bash
pnpm --filter @osstack/cli test -- hub-cli
pnpm --filter @osstack/cli typecheck
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/cli/src/hub-cli.ts packages/cli/src/hub-cli.test.ts packages/cli/src/bin.ts
git commit -m "feat(cli): add Private Hub candidate and publish commands"
```

## Task 9: Prove the Cross-Repository Private Hub Loop

**Repositories:** osstack and osbornhub

**Files:**
- Modify: osstack `docs/specs/OSSTACK_RUN_SPEC_V1.md`
- Modify: osstack `docs/product/06_SKILLS_AND_AGENT_REGISTRY.md`
- Modify: osbornhub `README.md`
- Modify: osbornhub `package.json`

- [ ] **Step 1: Run each repository's focused verification**

Hub:

```bash
npm run contract:test
npm test
npm run check
```

osstack:

```bash
pnpm --filter @osstack/contracts test
pnpm --filter @osstack/loop test
pnpm --filter @osstack/cli test -- hub-cli
pnpm typecheck
```

Expected: all commands PASS.

- [ ] **Step 2: Run one candidate-to-release smoke path**

```bash
export OSSTACK_HUB_ROOT=/Users/gilbertchen/Documents/CODE/osborn-studio-skill-hub
osstack hub candidate /Users/gilbertchen/Documents/CODE/stock-monitor/skills/earnings-research-book \
  --namespace organization/osborn \
  --reuse-scope team \
  --json
osstack hub publish finance.portfolio-pdf-report --gate team --surfaces api --json
```

Expected: candidate output contains a deterministic candidate ID for the external source reference. The separately managed Hub asset publish output contains a non-null release ID and SHA-256 digest. Running the managed asset publish again returns the same release identity without rewriting bytes.

- [ ] **Step 3: Run one osstack loop with publication evidence**

Enqueue a verified `skill.publish` task with `context.publish.skillId`, run the loop with publish enabled, then generate its report and proof pack.

Expected:

- Verification completes before publication.
- Loop state contains `published_asset`.
- Events contain `loop.skill.published` and `loop.skill.release_recorded`.
- Report includes release ID, namespace, gate, and digest.
- Proof validation passes without inventing missing evidence.

- [ ] **Step 4: Verify blocked rights and gate cases**

Run a client-scope candidate with empty client restrictions and a team asset below the score threshold.

Expected: both are blocked before deployment; neither result has release ID or digest; reasons appear in loop state and report.

- [ ] **Step 5: Document the operational contract**

Document:

- Project repository versus Hub release authority.
- Open publication protocol and osstack's optional role.
- Personal and organization namespace format.
- Client rights, redaction, and restriction behavior.
- Local/VPC execution assumptions.
- Idempotent publish, immutable conflict recovery, lock recovery, and rollback by deprecation/new version.
- Monthly Team packaging remains a commercial layer above these technical primitives.

- [ ] **Step 6: Run full verification**

Hub: `npm test && npm run check`

osstack: `pnpm test && pnpm typecheck && pnpm build`

Expected: all commands PASS.

- [ ] **Step 7: Commit documentation separately in each repository**

osstack:

```bash
git add docs/specs/OSSTACK_RUN_SPEC_V1.md docs/product/06_SKILLS_AND_AGENT_REGISTRY.md
git commit -m "docs: define auditable Hub release evidence"
```

osbornhub:

```bash
git add README.md package.json
git commit -m "docs: document Private Hub candidate and release flow"
```

## Completion Gate

The foundation is complete only when:

- A third-party producer can register a candidate without using osstack and without copying working source into Hub.
- osstack can register an external candidate and publish a Hub-managed asset through CLI argument arrays.
- Candidate registration does not imply release; generic external-source promotion remains outside this first foundation increment.
- Project source remains tied to an exact repository commit.
- Hub produces one immutable package for namespace, asset ID, and version.
- Repeating publication is idempotent; changed bytes at the same identity are rejected.
- Client-scope assets require restrictions and redaction evidence.
- Existing Hub assets remain valid through additive ownership defaults.
- Existing osstack publish status, retry, and block behavior remains compatible.
- Successful release identity appears in loop state, events, report, and proof evidence.
- Full tests, typechecks, and builds pass in both repositories.

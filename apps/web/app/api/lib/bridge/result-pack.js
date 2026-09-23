// Frozen S2 verifier port from Brain 3f7f485; schema and semantics preserved.
import Ajv from 'ajv';
import resultSchema from './result-pack.schema.json' with { type: 'json' };
import { CONTRACT_DIGEST, validate } from './contracts.js';
import { canonicalize, digest, fail, parseStrict, sha256 } from './json.js';
import { MAX_FILE_BYTES, MAX_FILES, MAX_PACK_BYTES, safePath } from './pack.js';

export const RESULT_CONTRACT_DIGEST = digest(resultSchema);
export const FROZEN_RESULT_CONTRACT_DIGEST =
  "f787e385e81274eec7b6a89b99b1ee0a459196482bc06d608b63399adf4d8388";
if (RESULT_CONTRACT_DIGEST !== FROZEN_RESULT_CONTRACT_DIGEST) fail("contract_digest_mismatch");
const ajv = new Ajv({ strict: true });
ajv.addFormat(
  "utc-rfc3339",
  (value        ) =>
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 19) === value.slice(0, 19),
);
ajv.addSchema(resultSchema);
const manifestCheck = ajv.compile({ $ref: `${resultSchema.$id}#/$defs/ResultManifest` });
const referencesCheck = ajv.compile({ $ref: `${resultSchema.$id}#/$defs/ReferenceManifest` });
const candidateCheck = ajv.compile({ $ref: `${resultSchema.$id}#/$defs/ResearchCandidate` });
const same = (a         , b         ) => canonicalize(a) === canonicalize(b);
const sourceKey = (ref           ) => canonicalize(ref);

function jsonList   (value         , check                       )      {
  if (!Array.isArray(value) || value.length > 128) fail("invalid_schema");
  return value.map(check);
}
function future(value        , now      ) {
  return Number.isFinite(+now) && Date.parse(value) > +now;
}
function approved(value        , now      ) {
  return Number.isFinite(Date.parse(value)) && Date.parse(value) <= +now;
}

function displayConfig(
  pack                    ,
  source                                     ,
  now      ,
)                {
  const rights = pack.rights.find(
    (row) =>
      row.policy_id === source.rights_policy_ref && row.version === source.rights_policy_version,
  );
  const grant = pack.grants.find((row) => row.grant_id === source.grant_id);
  const scope = pack.result.owner_scope;
  if (
    !rights ||
    !grant ||
    rights.classification === "unknown" ||
    rights.redistribution !== "allowed" ||
    rights.approved_by !== scope.user_id ||
    grant.confirmed_by !== scope.user_id ||
    grant.purpose !== "pa_reader_display" ||
    grant.recipient_system !== "pa-reader" ||
    !grant.input_selector.source_ids.includes(source.source_ref.source_id) ||
    !future(rights.valid_until, now) ||
    !future(grant.valid_until, now) ||
    !approved(rights.approved_at, now) ||
    !approved(grant.confirmed_at, now)
  )
    fail("policy_blocked");
  return { rights, grant };
}

function validateLinks(pack                    )       {
  const { result, references, manifest } = pack;
  if (
    !same(manifest.owner_scope, result.owner_scope) ||
    result.reference_manifest_ref !== "references.json" ||
    (result.display_payload_ref !== null && result.display_payload_ref !== "display.txt")
  )
    fail("invalid_schema");
  if (
    Date.parse(result.generated_at) > Date.parse(manifest.created_at) ||
    Date.parse(manifest.source_cutoff_at) > Date.parse(manifest.created_at)
  )
    fail("invalid_schema");
  if (result.review_status === "accepted" && result.reviewed_by !== result.owner_scope.user_id)
    fail("scope_denied");
  if (result.exposure_status === "independent" && result.exposure_refs.length > 0)
    fail("invalid_schema");
  if (result.exposure_status === "assisted_exposed" && result.exposure_refs.length === 0)
    fail("invalid_schema");
  const refKeys = new Set(result.source_refs.map(sourceKey));
  if (
    refKeys.size !== result.source_refs.length ||
    references.sources.length !== refKeys.size ||
    new Set(references.sources.map((row) => sourceKey(row.source_ref))).size !== refKeys.size
  )
    fail("invalid_schema");
  for (const ref of result.source_refs)
    if (!same(ref.owner_scope, result.owner_scope)) fail("scope_denied");
  if (
    new Set(pack.rights.map((row) => row.policy_id)).size !== pack.rights.length ||
    new Set(pack.grants.map((row) => row.grant_id)).size !== pack.grants.length
  )
    fail("invalid_schema");
  for (const right of pack.rights)
    if (!same(right.owner_scope, result.owner_scope)) fail("scope_denied");
  for (const grant of pack.grants) if (!same(grant.scope, result.owner_scope)) fail("scope_denied");
  if (
    !pack.rights.some((row) => row.policy_id === result.rights_policy_ref) ||
    !pack.grants.some((row) => row.grant_id === manifest.export_policy_ref)
  )
    fail("invalid_schema");
  for (const source of references.sources) {
    if (
      !refKeys.has(sourceKey(source.source_ref)) ||
      !pack.rights.some(
        (row) =>
          row.policy_id === source.rights_policy_ref &&
          row.version === source.rights_policy_version,
      ) ||
      !pack.grants.some((row) => row.grant_id === source.grant_id)
    )
      fail("invalid_schema");
  }
  const claimIds = new Set        ();
  for (const claim of references.claims) {
    if (
      claimIds.has(claim.claim_id) ||
      !refKeys.has(sourceKey(claim.source_ref)) ||
      claim.span.end <= claim.span.start ||
      (claim.quote !== null && Buffer.byteLength(claim.quote) !== claim.span.end - claim.span.start)
    )
      fail("invalid_schema");
    claimIds.add(claim.claim_id);
  }
  for (const candidate of pack.researchCandidates) {
    if (
      candidate.selected_by !== result.owner_scope.user_id ||
      candidate.source_refs.some((ref) => !refKeys.has(sourceKey(ref))) ||
      candidate.claim_refs.some((id) => !claimIds.has(id)) ||
      candidate.wiki_revision_refs.some((id) => id !== result.revision_id) ||
      candidate.rights_policy_refs.some(
        (id) => !pack.rights.some((right) => right.policy_id === id),
      ) ||
      (candidate.thesis_ref &&
        (/^(?:\/|file:|[A-Za-z]:[\\/])/.test(candidate.thesis_ref) ||
          candidate.thesis_ref.includes("..")))
    )
      fail("invalid_schema");
  }
  const containsContent =
    pack.displayText !== null ||
    references.claims.some((row) => row.text !== null || row.quote !== null) ||
    pack.researchCandidates.length > 0;
  if (containsContent)
    for (const source of references.sources)
      displayConfig(pack, source, new Date(manifest.created_at));
  if (pack.displayText !== null && sha256(pack.displayText) !== result.content_sha256)
    fail("hash_mismatch");
}

/** File integrity and frozen contract check. This does not trust sender identity or self-issued grants. */
export function verifyResultPack(files                        )                     {
  const paths = Object.keys(files);
  if (paths.length > MAX_FILES) fail("input_limit");
  let bytes = 0;
  for (const relative of paths) {
    safePath(relative);
    const value = files[relative];
    if (!Buffer.isBuffer(value)) fail("invalid_schema");
    bytes += value.byteLength;
    if (value.byteLength > MAX_FILE_BYTES || bytes > MAX_PACK_BYTES) fail("input_limit");
  }
  if (!files["manifest.json"]) fail("invalid_schema");
  const header = parseStrict(files["manifest.json"]);
  if (!header || typeof header !== "object" || Array.isArray(header)) fail("invalid_schema");
  if (
    (header                  ).schema_name !== "brain-result-pack" ||
    (header                  ).schema_version !== "1.0"
  )
    fail("unsupported_version");
  if (!manifestCheck(header)) fail("invalid_schema");
  const manifest = header                  ;
  if (
    manifest.contract_digest !== RESULT_CONTRACT_DIGEST ||
    manifest.extensions?.["brain.source_contract_digest"] !== CONTRACT_DIGEST ||
    digest(manifest.payload_manifest) !== manifest.payload_digest
  )
    fail("hash_mismatch");
  const listed = new Set        ();
  let previous = "";
  for (const entry of manifest.payload_manifest) {
    const relative = safePath(entry.relative_path);
    if (
      relative <= previous ||
      relative === "manifest.json" ||
      listed.has(relative) ||
      !Object.hasOwn(files, relative)
    )
      fail("invalid_schema");
    previous = relative;
    listed.add(relative);
    const body = files[relative];
    if (!body || body.byteLength !== entry.size_bytes || sha256(body) !== entry.sha256)
      fail("hash_mismatch");
    if (
      entry.media_type !==
      (relative.endsWith(".json") ? "application/json" : "text/plain; charset=utf-8")
    )
      fail("invalid_schema");
  }
  const required = [
    "result.json",
    "references.json",
    "research-candidates.json",
    "rights.json",
    "grants.json",
  ];
  if (
    listed.size + 1 !== paths.length ||
    required.some((file) => !listed.has(file)) ||
    [...listed].some((file) => !required.includes(file) && file !== "display.txt")
  )
    fail("invalid_schema");
  const read = (file        ) => {
    const body = files[file];
    if (!body) fail("invalid_schema");
    const value = parseStrict(body);
    if (!body.equals(Buffer.from(canonicalize(value)))) fail("noncanonical_json");
    return value;
  };
  const result = validate                     ("BrainResultEnvelope", read("result.json"));
  const rawReferences = read("references.json");
  if (!referencesCheck(rawReferences)) fail("invalid_schema");
  const references = rawReferences                    ;
  const researchCandidates = jsonList(read("research-candidates.json"), (value) => {
    if (!candidateCheck(value)) fail("invalid_schema");
    return value                     ;
  });
  const rights = jsonList(read("rights.json"), (value) =>
    validate              ("RightsPolicy", value),
  );
  const grants = jsonList(read("grants.json"), (value) =>
    validate                 ("ProcessingGrant", value),
  );
  let displayText                = null;
  if (result.display_payload_ref !== null) {
    if (result.display_payload_ref !== "display.txt" || !listed.has("display.txt"))
      fail("invalid_schema");
    try {
      displayText = new TextDecoder("utf-8", { fatal: true }).decode(files["display.txt"]);
    } catch {
      fail("invalid_utf8");
    }
  } else if (listed.has("display.txt")) fail("invalid_schema");
  const pack = { manifest, result, references, researchCandidates, rights, grants, displayText };
  validateLinks(pack);
  return pack;
}

/** PA passes server-resolved scope and explicitly trusted display configs; package grants alone confer no access. */
export function requireDailyBaseline(
  pack                    ,
  options                                                                          ,
)         {
  const { result } = pack;
  if (
    result.evaluation_mode !== "baseline" ||
    result.exposure_status !== "independent" ||
    result.review_status !== "accepted" ||
    result.validity !== "current" ||
    pack.displayText === null
  )
    fail("not_daily_baseline");
  if (!same(options.ownerScope, result.owner_scope)) fail("scope_denied");
  const payloads                         = {
    "result.json": Buffer.from(canonicalize(pack.result)),
    "references.json": Buffer.from(canonicalize(pack.references)),
    "research-candidates.json": Buffer.from(canonicalize(pack.researchCandidates)),
    "rights.json": Buffer.from(canonicalize(pack.rights)),
    "grants.json": Buffer.from(canonicalize(pack.grants)),
    "display.txt": Buffer.from(pack.displayText),
  };
  for (const entry of pack.manifest.payload_manifest) {
    const body = payloads[entry.relative_path];
    if (!body || sha256(body) !== entry.sha256 || body.length !== entry.size_bytes)
      fail("hash_mismatch");
  }
  validateLinks(pack);
  for (const source of pack.references.sources) {
    const config = displayConfig(pack, source, options.now);
    if (!options.trustedDisplayConfigs.some((trusted) => same(trusted, config)))
      fail("policy_blocked");
  }
  return pack.displayText;
}

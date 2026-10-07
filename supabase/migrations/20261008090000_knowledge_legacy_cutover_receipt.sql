-- Evidence for the one-time legacy write fence cutover (knowledge loop item 6). Additive, private.
-- ops/knowledge-fence/cutover.sql records here every fingerprint it re-baselines (previous and new
-- hash) and every row it deletes (the full row), in the same transaction that activates the fence.
-- Nothing reads it at runtime; it keeps the cutover auditable and the deletions recoverable.
BEGIN;
CREATE TABLE IF NOT EXISTS public.knowledge_legacy_cutover_receipt (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  subject text NOT NULL CHECK (subject IN ('saved_urls','articles_queue')),
  subject_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('rebaseline_bridge_columns','rebaseline_read_state','delete_duplicate_save','delete_legacy_queue')),
  previous_hash text CHECK (previous_hash ~ '^[0-9a-f]{64}$'),
  new_hash text CHECK (new_hash ~ '^[0-9a-f]{64}$'),
  deleted_row jsonb CHECK (deleted_row IS NULL OR jsonb_typeof(deleted_row) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, subject, subject_id, action),
  CHECK ((action LIKE 'rebaseline_%') = (previous_hash IS NOT NULL AND new_hash IS NOT NULL AND deleted_row IS NULL)),
  CHECK ((action LIKE 'delete_%') = (deleted_row IS NOT NULL))
);
ALTER TABLE public.knowledge_legacy_cutover_receipt ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.knowledge_legacy_cutover_receipt FROM PUBLIC, anon, authenticated, service_role;
COMMIT;

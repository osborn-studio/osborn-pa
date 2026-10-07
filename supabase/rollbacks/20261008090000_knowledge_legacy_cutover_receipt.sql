-- Only before the cutover has run: afterwards the receipts are the audit trail of an irreversible change.
BEGIN;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.knowledge_legacy_cutover_receipt) THEN
    RAISE EXCEPTION 'KNOWLEDGE_CUTOVER_RECEIPTS_PRESENT';
  END IF;
END $$;
DROP TABLE public.knowledge_legacy_cutover_receipt;
COMMIT;

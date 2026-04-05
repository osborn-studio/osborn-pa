-- Migration: Add read_at column to saved_urls for read/unread tracking
-- Run in Supabase Dashboard → SQL Editor

ALTER TABLE saved_urls ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ DEFAULT NULL;

-- Index for filtering by read status
CREATE INDEX IF NOT EXISTS idx_saved_urls_read_at ON saved_urls (read_at);

-- RLS: ensure anon key can update read_at
-- (saved_urls should already have INSERT policy; add UPDATE if missing)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'saved_urls' AND policyname = 'anon_update_saved_urls'
  ) THEN
    CREATE POLICY anon_update_saved_urls ON saved_urls FOR UPDATE TO anon USING (true) WITH CHECK (true);
  END IF;
END $$;

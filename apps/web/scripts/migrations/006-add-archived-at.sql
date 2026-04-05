-- Migration: Add archived_at column for article archive feature
-- Run in Supabase Dashboard → SQL Editor

ALTER TABLE saved_urls ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ DEFAULT NULL;
CREATE INDEX IF NOT EXISTS idx_saved_urls_archived_at ON saved_urls (archived_at);

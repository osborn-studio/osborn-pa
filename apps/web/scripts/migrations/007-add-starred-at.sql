-- Migration: Add starred_at for article favorites
-- Run in Supabase Dashboard → SQL Editor
ALTER TABLE saved_urls ADD COLUMN IF NOT EXISTS starred_at TIMESTAMPTZ DEFAULT NULL;

-- Migration: Add summary + channel columns to saved_urls for reader UI
-- Run in Supabase Dashboard → SQL Editor

ALTER TABLE saved_urls ADD COLUMN IF NOT EXISTS summary TEXT DEFAULT NULL;
ALTER TABLE saved_urls ADD COLUMN IF NOT EXISTS channel TEXT DEFAULT NULL;

-- Backfill existing records: extract summary from articles_queue if still available
-- (manual step — most data is in Obsidian vault markdown files)

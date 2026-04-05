-- Migration: Add content column to saved_urls for full article storage
-- This allows Vercel to serve article content without reading local vault files
-- Run in Supabase Dashboard → SQL Editor

ALTER TABLE saved_urls ADD COLUMN IF NOT EXISTS content TEXT DEFAULT NULL;
ALTER TABLE saved_urls ADD COLUMN IF NOT EXISTS source_type TEXT DEFAULT NULL;

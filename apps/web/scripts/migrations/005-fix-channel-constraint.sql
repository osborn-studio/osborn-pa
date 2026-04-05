-- Migration: Remove restrictive channel check constraint on articles_queue
-- Allows new channels like "chrome-clipper", "wechat-cloudbot" etc.
-- Run in Supabase Dashboard → SQL Editor

-- Drop the old constraint
ALTER TABLE articles_queue DROP CONSTRAINT IF EXISTS articles_queue_channel_check;

-- Add a more permissive constraint (or no constraint at all for flexibility)
-- No constraint — channel is just a free-text label

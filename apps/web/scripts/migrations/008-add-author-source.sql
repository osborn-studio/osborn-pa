-- Add author and source_name columns for article metadata
ALTER TABLE saved_urls ADD COLUMN IF NOT EXISTS author TEXT DEFAULT NULL;
ALTER TABLE saved_urls ADD COLUMN IF NOT EXISTS source_name TEXT DEFAULT NULL;

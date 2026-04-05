-- Agent files table for OSBORN Portal
-- Stores agent MD configuration files in the cloud

CREATE TABLE IF NOT EXISTS agent_files (
  id          BIGSERIAL PRIMARY KEY,
  agent_id    TEXT NOT NULL,              -- e.g. 'osborn', 'personal_assistant'
  filename    TEXT NOT NULL,              -- e.g. 'soul.md', 'identity.md'
  content     TEXT NOT NULL DEFAULT '',   -- English MD content
  cn_cache    TEXT,                       -- Cached Chinese translation
  role        TEXT DEFAULT 'sub',         -- 'core' or 'sub'
  agent_name  TEXT,                       -- Display name e.g. 'OSBORN'
  agent_icon  TEXT DEFAULT '🤖',
  agent_color TEXT DEFAULT '#6366f1',
  agent_desc  TEXT DEFAULT '',
  agent_model TEXT DEFAULT 'claude-sonnet-4-20250514',
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(agent_id, filename)
);

-- Index for listing agents
CREATE INDEX IF NOT EXISTS idx_agent_files_agent_id ON agent_files(agent_id);

-- Agent edit history
CREATE TABLE IF NOT EXISTS agent_history (
  id          BIGSERIAL PRIMARY KEY,
  agent_id    TEXT NOT NULL,
  filename    TEXT NOT NULL,
  content     TEXT NOT NULL,
  edit_summary TEXT,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_history_agent ON agent_history(agent_id, created_at DESC);

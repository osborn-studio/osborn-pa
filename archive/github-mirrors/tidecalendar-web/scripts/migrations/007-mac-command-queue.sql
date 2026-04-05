-- Mac mini command queue for OSBORN "secret weapon" voice commands
CREATE TABLE IF NOT EXISTS mac_command_queue (
  id BIGSERIAL PRIMARY KEY,
  command TEXT NOT NULL,
  status TEXT DEFAULT 'pending',
  result TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_mac_queue_status ON mac_command_queue(status, created_at);

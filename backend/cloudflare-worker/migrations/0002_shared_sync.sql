-- Opaque encrypted documents only. Never store plaintext study records in D1.
ALTER TABLE devices ADD COLUMN session_hash TEXT;
CREATE INDEX IF NOT EXISTS idx_devices_session_hash ON devices(session_hash);

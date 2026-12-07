-- Smart Test Sheet — Additive D1 Migration (smart-test-shared-data)
-- Preserves all existing tables & rows:
--   accounts, devices, device_pair_codes, sync_documents, sync_events
-- Additional columns on existing tables (such as role, wrapped_dek, wrapped_dek_nonce,
-- last_sync_at, is_deleted, must_change_password, etc.) are added idempotently
-- at runtime via PRAGMA table_info checks in d1_schema.js so pre-existing
-- production tables are never dropped or overwritten.

CREATE TABLE IF NOT EXISTS accounts (
  account_id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  username_lower TEXT UNIQUE,
  auth_salt TEXT NOT NULL,
  auth_verifier TEXT NOT NULL,
  encryption_salt TEXT NOT NULL,
  kdf_iterations INTEGER NOT NULL DEFAULT 100000,
  role TEXT NOT NULL DEFAULT 'user',
  wrapped_dek TEXT NOT NULL DEFAULT '',
  wrapped_dek_nonce TEXT NOT NULL DEFAULT '',
  public_user_id TEXT NOT NULL DEFAULT '',
  is_deleted INTEGER NOT NULL DEFAULT 0,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  last_sync_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS devices (
  device_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  device_name TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT 'web',
  app_version TEXT NOT NULL DEFAULT '',
  revoked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  last_seen_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS device_pair_codes (
  code_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  device_id TEXT NOT NULL DEFAULT '',
  pair_code_hash TEXT NOT NULL DEFAULT '',
  encrypted_dek_bundle TEXT NOT NULL DEFAULT '',
  bundle_nonce TEXT NOT NULL DEFAULT '',
  expires_at INTEGER NOT NULL DEFAULT 0,
  redeemed_at INTEGER NOT NULL DEFAULT 0,
  redeemed_device_id TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sync_documents (
  account_id TEXT NOT NULL,
  doc_id TEXT NOT NULL DEFAULT 'main',
  ciphertext TEXT NOT NULL,
  nonce TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  payload_hash TEXT NOT NULL DEFAULT '',
  updated_by_device TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, doc_id)
);

CREATE TABLE IF NOT EXISTS sync_events (
  event_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  device_id TEXT NOT NULL DEFAULT '',
  doc_id TEXT NOT NULL DEFAULT 'main',
  revision INTEGER NOT NULL DEFAULT 0,
  event_type TEXT NOT NULL DEFAULT 'sync',
  details TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  last_used_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS recovery_tickets (
  ticket_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  issued_by TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sync_backup_snapshots (
  backup_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  doc_id TEXT NOT NULL DEFAULT 'backup_pre_merge',
  ciphertext TEXT NOT NULL,
  nonce TEXT NOT NULL,
  source_revision INTEGER NOT NULL DEFAULT 0,
  updated_by_device TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_devices_account ON devices(account_id, revoked);
CREATE INDEX IF NOT EXISTS idx_sessions_account ON sessions(account_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_recovery_account ON recovery_tickets(account_id, used_at);
CREATE INDEX IF NOT EXISTS idx_sync_events_account ON sync_events(account_id, created_at);
CREATE INDEX IF NOT EXISTS idx_pair_codes_hash ON device_pair_codes(pair_code_hash);

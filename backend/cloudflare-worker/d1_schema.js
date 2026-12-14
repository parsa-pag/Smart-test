/**
 * Idempotent, non-destructive D1 schema inspection & additive column migration.
 * Never drops existing tables or rows in `smart-test-shared-data`.
 */

const schemaCache = new WeakMap();

async function getTableColumns(db, tableName) {
  const res = await db.prepare(`PRAGMA table_info(${tableName})`).all();
  const rows = Array.isArray(res?.results) ? res.results : [];
  const cols = new Map();
  for (const r of rows) {
    if (r && r.name) {
      cols.set(String(r.name), {
        name: String(r.name),
        type: String(r.type || ''),
        notnull: Number(r.notnull || 0),
        pk: Number(r.pk || 0)
      });
    }
  }
  return cols;
}

async function addMissingColumns(db, tableName, existingCols, colDefs) {
  for (const [colName, sqlType] of colDefs) {
    if (!existingCols.has(colName)) {
      await db.prepare(`ALTER TABLE ${tableName} ADD COLUMN ${colName} ${sqlType}`).run();
      existingCols.set(colName, { name: colName, type: sqlType, notnull: 0, pk: 0 });
    }
  }
}

export async function ensureD1Schema(db) {
  if (!db) return null;
  if (schemaCache.has(db)) {
    return schemaCache.get(db);
  }

  const initPromise = (async () => {
    const ddlStatements = [
      `CREATE TABLE IF NOT EXISTS accounts (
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
        is_private INTEGER NOT NULL DEFAULT 0,
        is_deleted INTEGER NOT NULL DEFAULT 0,
        must_change_password INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL DEFAULT 0,
        last_sync_at INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE TABLE IF NOT EXISTS devices (
        device_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        device_name TEXT NOT NULL DEFAULT '',
        platform TEXT NOT NULL DEFAULT 'web',
        app_version TEXT NOT NULL DEFAULT '',
        revoked INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL DEFAULT 0,
        last_seen_at INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE TABLE IF NOT EXISTS device_pair_codes (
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
      )`,
      `CREATE TABLE IF NOT EXISTS sync_documents (
        account_id TEXT NOT NULL,
        doc_id TEXT NOT NULL DEFAULT 'main',
        ciphertext TEXT NOT NULL,
        nonce TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        payload_hash TEXT NOT NULL DEFAULT '',
        updated_by_device TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (account_id, doc_id)
      )`,
      `CREATE TABLE IF NOT EXISTS sync_events (
        event_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        device_id TEXT NOT NULL DEFAULT '',
        doc_id TEXT NOT NULL DEFAULT 'main',
        revision INTEGER NOT NULL DEFAULT 0,
        event_type TEXT NOT NULL DEFAULT 'sync',
        details TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL DEFAULT 0,
        last_used_at INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE TABLE IF NOT EXISTS recovery_tickets (
        ticket_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        code_hash TEXT NOT NULL,
        issued_by TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE TABLE IF NOT EXISTS sync_backup_snapshots (
        backup_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        doc_id TEXT NOT NULL DEFAULT 'backup_pre_merge',
        ciphertext TEXT NOT NULL,
        nonce TEXT NOT NULL,
        source_revision INTEGER NOT NULL DEFAULT 0,
        updated_by_device TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE TABLE IF NOT EXISTS daily_study_snapshots (
        day_key TEXT NOT NULL,
        public_user_id TEXT NOT NULL,
        study_sec INTEGER NOT NULL DEFAULT 0,
        is_private INTEGER NOT NULL DEFAULT 0,
        display_name TEXT NOT NULL DEFAULT '',
        avatar TEXT NOT NULL DEFAULT '🎓',
        studying_now INTEGER NOT NULL DEFAULT 0,
        studying_title TEXT NOT NULL DEFAULT '',
        prev_rank INTEGER,
        updated_at INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day_key, public_user_id)
      )`,
      `CREATE TABLE IF NOT EXISTS sync_media (
        account_id TEXT NOT NULL,
        media_id TEXT NOT NULL,
        ciphertext TEXT NOT NULL,
        nonce TEXT NOT NULL,
        payload_hash TEXT NOT NULL DEFAULT '',
        updated_by_device TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (account_id, media_id)
      )`
    ];

    for (const sql of ddlStatements) {
      await db.prepare(sql).run();
    }

    const accountsCols = await getTableColumns(db, 'accounts');
    await addMissingColumns(db, 'accounts', accountsCols, [
      ['username', "TEXT NOT NULL DEFAULT ''"],
      ['username_lower', 'TEXT'],
      ['role', "TEXT NOT NULL DEFAULT 'user'"],
      ['wrapped_dek', "TEXT NOT NULL DEFAULT ''"],
      ['wrapped_dek_nonce', "TEXT NOT NULL DEFAULT ''"],
      ['public_user_id', "TEXT NOT NULL DEFAULT ''"],
      ['is_private', 'INTEGER NOT NULL DEFAULT 0'],
      ['is_deleted', 'INTEGER NOT NULL DEFAULT 0'],
      ['must_change_password', 'INTEGER NOT NULL DEFAULT 0'],
      ['created_at', 'INTEGER NOT NULL DEFAULT 0'],
      ['updated_at', 'INTEGER NOT NULL DEFAULT 0'],
      ['last_sync_at', 'INTEGER NOT NULL DEFAULT 0']
    ]);

    const devicesCols = await getTableColumns(db, 'devices');
    await addMissingColumns(db, 'devices', devicesCols, [
      ['device_name', "TEXT NOT NULL DEFAULT ''"],
      ['platform', "TEXT NOT NULL DEFAULT 'web'"],
      ['app_version', "TEXT NOT NULL DEFAULT ''"],
      ['revoked', 'INTEGER NOT NULL DEFAULT 0'],
      ['created_at', 'INTEGER NOT NULL DEFAULT 0'],
      ['last_seen_at', 'INTEGER NOT NULL DEFAULT 0']
    ]);

    const pairCols = await getTableColumns(db, 'device_pair_codes');
    await addMissingColumns(db, 'device_pair_codes', pairCols, [
      ['code_id', 'TEXT'],
      ['device_id', "TEXT NOT NULL DEFAULT ''"],
      ['pair_code_hash', "TEXT NOT NULL DEFAULT ''"],
      ['encrypted_dek_bundle', "TEXT NOT NULL DEFAULT ''"],
      ['bundle_nonce', "TEXT NOT NULL DEFAULT ''"],
      ['expires_at', 'INTEGER NOT NULL DEFAULT 0'],
      ['redeemed_at', 'INTEGER NOT NULL DEFAULT 0'],
      ['redeemed_device_id', "TEXT NOT NULL DEFAULT ''"],
      ['created_at', 'INTEGER NOT NULL DEFAULT 0']
    ]);

    const syncDocsCols = await getTableColumns(db, 'sync_documents');
    await addMissingColumns(db, 'sync_documents', syncDocsCols, [
      ['doc_id', "TEXT NOT NULL DEFAULT 'main'"],
      ['payload_hash', "TEXT NOT NULL DEFAULT ''"],
      ['updated_by_device', "TEXT NOT NULL DEFAULT ''"],
      ['updated_at', 'INTEGER NOT NULL DEFAULT 0']
    ]);

    const syncEventsCols = await getTableColumns(db, 'sync_events');
    await addMissingColumns(db, 'sync_events', syncEventsCols, [
      ['event_id', 'TEXT'],
      ['device_id', "TEXT NOT NULL DEFAULT ''"],
      ['doc_id', "TEXT NOT NULL DEFAULT 'main'"],
      ['revision', 'INTEGER NOT NULL DEFAULT 0'],
      ['event_type', "TEXT NOT NULL DEFAULT 'sync'"],
      ['details', "TEXT NOT NULL DEFAULT ''"],
      ['created_at', 'INTEGER NOT NULL DEFAULT 0']
    ]);

    // Backfill lowercase usernames & primary admin role on existing rows safely
    await db.prepare(
      `UPDATE accounts SET username_lower = LOWER(TRIM(username))
       WHERE username IS NOT NULL AND username != '' AND (username_lower IS NULL OR username_lower = '')`
    ).run();
    await db.prepare(
      `UPDATE accounts SET role = 'admin'
       WHERE LOWER(TRIM(COALESCE(username, ''))) = 'parsa_pag' AND COALESCE(is_deleted, 0) = 0 AND COALESCE(role, 'user') != 'admin'`
    ).run();

    const indexStatements = [
      `CREATE INDEX IF NOT EXISTS idx_accounts_username_lower ON accounts(username_lower)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_username_lower_unique ON accounts(username_lower) WHERE username_lower IS NOT NULL AND username_lower != ''`,
      `CREATE INDEX IF NOT EXISTS idx_devices_account ON devices(account_id, revoked)`,
      `CREATE INDEX IF NOT EXISTS idx_sessions_account ON sessions(account_id, revoked_at)`,
      `CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash)`,
      `CREATE INDEX IF NOT EXISTS idx_recovery_account ON recovery_tickets(account_id, used_at)`,
      `CREATE INDEX IF NOT EXISTS idx_sync_events_account ON sync_events(account_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_pair_codes_hash ON device_pair_codes(pair_code_hash)`,
      `CREATE INDEX IF NOT EXISTS idx_daily_snapshots_day ON daily_study_snapshots(day_key, is_private, study_sec DESC)`
    ];
    for (const sql of indexStatements) {
      await db.prepare(sql).run();
    }

    const syncPkCols = Array.from(syncDocsCols.values())
      .filter(c => c.pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map(c => c.name);
    const syncSupportsMultiDocs = !(syncPkCols.length === 1 && syncPkCols[0] === 'account_id');

    const pairPkCol = Array.from(pairCols.values()).find(c => c.pk > 0)?.name || 'code_id';
    const eventPkCol = Array.from(syncEventsCols.values()).find(c => c.pk > 0)?.name || 'event_id';
    const eventPkIsIntegerId = eventPkCol === 'id' && /int/i.test(syncEventsCols.get('id')?.type || '');

    return {
      syncSupportsMultiDocs,
      syncDocsHasIdCol: syncDocsCols.has('id'),
      pairPkCol,
      pairHasCodeCol: pairCols.has('code'),
      eventPkCol,
      eventPkIsIntegerId,
      eventHasLegacyRevisionCols: syncEventsCols.has('base_revision') && syncEventsCols.has('new_revision'),
      accountsHasDisplayName: accountsCols.has('display_name')
    };
  })();

  schemaCache.set(db, initPromise);
  try {
    return await initPromise;
  } catch (err) {
    schemaCache.delete(db);
    throw err;
  }
}

export function resetSchemaCacheForTests(db) {
  if (db) schemaCache.delete(db);
}

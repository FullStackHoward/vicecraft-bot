'use strict'

// SQLite storage (spec section 7). One file, bot-local.
//
// Fail closed (spec 5.2): `healthy()` is checked before every enforcement
// action. A file that disappears or stops answering makes it false, and the
// enforcer then does nothing and alerts.

const fs = require('node:fs')
const path = require('node:path')
const Database = require('better-sqlite3')

const SCHEMA = `
CREATE TABLE IF NOT EXISTS links (
  discord_id TEXT PRIMARY KEY,
  xuid TEXT UNIQUE NOT NULL,
  gamertag TEXT NOT NULL,
  linked_at INTEGER NOT NULL,
  method TEXT NOT NULL,
  assigned_by TEXT
);
CREATE TABLE IF NOT EXISTS link_codes (
  code TEXT PRIMARY KEY,
  discord_id TEXT NOT NULL,
  claimed_gamertag TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE TABLE IF NOT EXISTS link_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  discord_id TEXT NOT NULL,
  claimed_gamertag TEXT NOT NULL,
  xuid TEXT,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  decided_by TEXT,
  decided_at INTEGER
);
CREATE TABLE IF NOT EXISTS roster_seen (
  xuid TEXT PRIMARY KEY,
  gamertag TEXT,
  platform TEXT,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  xuid TEXT NOT NULL,
  joined_at INTEGER NOT NULL,
  left_at INTEGER
);
CREATE INDEX IF NOT EXISTS sessions_open ON sessions (xuid, left_at);
CREATE TABLE IF NOT EXISTS actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  xuid TEXT,
  gamertag TEXT,
  reason TEXT,
  actor TEXT,
  result TEXT
);
CREATE TABLE IF NOT EXISTS exempt (
  xuid TEXT PRIMARY KEY,
  note TEXT
);
CREATE TABLE IF NOT EXISTS removal_counts (
  xuid TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS removal_counts_xuid ON removal_counts (xuid, at);
CREATE TABLE IF NOT EXISTS feed_items_posted (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  item_at INTEGER,
  posted_at INTEGER NOT NULL,
  author_xuid TEXT,
  discord_message_id TEXT,
  status TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS feed_state (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS bot_state (
  key TEXT PRIMARY KEY,
  value TEXT
);
`

function openDb (dbPath, { now = Date.now } = {}) {
  const inMemory = dbPath === ':memory:'
  const existed = inMemory ? false : fs.existsSync(dbPath)
  if (!inMemory) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 })
  }
  const db = new Database(dbPath)
  if (!inMemory) {
    try { fs.chmodSync(dbPath, 0o600) } catch { /* best effort */ }
  }
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.exec(SCHEMA)

  const q = {
    getState: db.prepare('SELECT value FROM bot_state WHERE key = ?'),
    setState: db.prepare('INSERT INTO bot_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    getFeedState: db.prepare('SELECT value FROM feed_state WHERE key = ?'),
    setFeedState: db.prepare('INSERT INTO feed_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),

    linkByDiscord: db.prepare('SELECT * FROM links WHERE discord_id = ?'),
    linkByXuid: db.prepare('SELECT * FROM links WHERE xuid = ?'),
    insertLink: db.prepare('INSERT INTO links (discord_id, xuid, gamertag, linked_at, method, assigned_by) VALUES (?, ?, ?, ?, ?, ?)'),
    deleteLinkByDiscord: db.prepare('DELETE FROM links WHERE discord_id = ?'),
    deleteLinkByXuid: db.prepare('DELETE FROM links WHERE xuid = ?'),
    allLinks: db.prepare('SELECT * FROM links'),

    insertCode: db.prepare('INSERT INTO link_codes (code, discord_id, claimed_gamertag, expires_at) VALUES (?, ?, ?, ?)'),
    getCode: db.prepare('SELECT * FROM link_codes WHERE code = ?'),
    useCode: db.prepare('UPDATE link_codes SET used_at = ? WHERE code = ? AND used_at IS NULL'),
    expireCodesFor: db.prepare('UPDATE link_codes SET used_at = ? WHERE discord_id = ? AND used_at IS NULL'),
    purgeCodes: db.prepare('DELETE FROM link_codes WHERE expires_at < ?'),

    insertClaim: db.prepare('INSERT INTO link_claims (discord_id, claimed_gamertag, xuid, created_at) VALUES (?, ?, ?, ?)'),
    getClaim: db.prepare('SELECT * FROM link_claims WHERE id = ?'),
    decideClaim: db.prepare("UPDATE link_claims SET status = ?, decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'"),

    upsertSeen: db.prepare(`INSERT INTO roster_seen (xuid, gamertag, platform, first_seen, last_seen) VALUES (@xuid, @gamertag, @platform, @at, @at)
      ON CONFLICT(xuid) DO UPDATE SET gamertag = COALESCE(excluded.gamertag, gamertag), platform = COALESCE(excluded.platform, platform), last_seen = excluded.last_seen`),
    getSeen: db.prepare('SELECT * FROM roster_seen WHERE xuid = ?'),
    seenByGamertag: db.prepare('SELECT * FROM roster_seen WHERE lower(gamertag) = lower(?) ORDER BY last_seen DESC LIMIT 1'),
    searchSeen: db.prepare("SELECT * FROM roster_seen WHERE gamertag LIKE ? ESCAPE '\\' ORDER BY last_seen DESC LIMIT 25"),
    recentUnlinked: db.prepare(`SELECT s.* FROM roster_seen s LEFT JOIN links l ON l.xuid = s.xuid LEFT JOIN exempt e ON e.xuid = s.xuid
      WHERE l.xuid IS NULL AND e.xuid IS NULL ORDER BY s.last_seen DESC LIMIT ?`),

    openSession: db.prepare('INSERT INTO sessions (xuid, joined_at) VALUES (?, ?)'),
    closeSession: db.prepare('UPDATE sessions SET left_at = ? WHERE xuid = ? AND left_at IS NULL'),
    closeAllSessions: db.prepare('UPDATE sessions SET left_at = ? WHERE left_at IS NULL'),

    insertAction: db.prepare('INSERT INTO actions (at, kind, xuid, gamertag, reason, actor, result) VALUES (@at, @kind, @xuid, @gamertag, @reason, @actor, @result)'),
    lastAction: db.prepare('SELECT * FROM actions WHERE kind = ? ORDER BY id DESC LIMIT 1'),
    countActionsSince: db.prepare('SELECT COUNT(*) AS n FROM actions WHERE kind = ? AND at >= ?'),
    lastBanState: db.prepare("SELECT kind FROM actions WHERE xuid = ? AND kind IN ('ban', 'unban') AND result = 'ok' ORDER BY id DESC LIMIT 1"),

    isExempt: db.prepare('SELECT 1 FROM exempt WHERE xuid = ?'),
    addExempt: db.prepare('INSERT OR REPLACE INTO exempt (xuid, note) VALUES (?, ?)'),

    addRemoval: db.prepare('INSERT INTO removal_counts (xuid, at) VALUES (?, ?)'),
    countRemovals: db.prepare('SELECT COUNT(*) AS n FROM removal_counts WHERE xuid = ? AND at >= ?'),
    purgeRemovals: db.prepare('DELETE FROM removal_counts WHERE at < ?'),

    feedSeen: db.prepare('SELECT * FROM feed_items_posted WHERE id = ?'),
    feedInsert: db.prepare(`INSERT OR IGNORE INTO feed_items_posted (id, kind, item_at, posted_at, author_xuid, discord_message_id, status)
      VALUES (@id, @kind, @item_at, @posted_at, @author_xuid, @discord_message_id, @status)`),
    feedUpdate: db.prepare('UPDATE feed_items_posted SET status = ?, discord_message_id = COALESCE(?, discord_message_id) WHERE id = ?'),
    feedByMessage: db.prepare('SELECT * FROM feed_items_posted WHERE discord_message_id = ?'),
    feedCountStatus: db.prepare('SELECT COUNT(*) AS n FROM feed_items_posted WHERE status = ?'),
  }

  return {
    raw: db,
    q,
    path: dbPath,
    createdThisBoot: !inMemory && !existed,
    now,

    // True while the file is present and answers a query. Checked before
    // every removal so a deleted or broken database never drives enforcement.
    healthy () {
      try {
        if (!inMemory && !fs.existsSync(dbPath)) return false
        db.prepare('SELECT COUNT(*) FROM links').get()
        return true
      } catch {
        return false
      }
    },

    getState (key) { return q.getState.get(key)?.value ?? null },
    setState (key, value) { q.setState.run(key, value == null ? null : String(value)) },
    getFeedState (key) { return q.getFeedState.get(key)?.value ?? null },
    setFeedState (key, value) { q.setFeedState.run(key, value == null ? null : String(value)) },

    logAction ({ kind, xuid = null, gamertag = null, reason = null, actor = null, result = null }) {
      q.insertAction.run({ at: now(), kind, xuid, gamertag, reason, actor, result })
    },

    transaction (fn) { return db.transaction(fn)() },
    close () { db.close() },
  }
}

module.exports = { openDb }

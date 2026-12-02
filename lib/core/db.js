'use strict'

// SQLite storage (spec section 7, minus the linking and removal tables). One
// file, bot-local: who has been seen, play sessions (for /mc playtime and
// /mc lastseen), the Realm Feed's dedupe and cursor state, and a little bot
// state such as the live player list's message id.

const fs = require('node:fs')
const path = require('node:path')
const Database = require('better-sqlite3')

const SCHEMA = `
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

    upsertSeen: db.prepare(`INSERT INTO roster_seen (xuid, gamertag, platform, first_seen, last_seen) VALUES (@xuid, @gamertag, @platform, @at, @at)
      ON CONFLICT(xuid) DO UPDATE SET gamertag = COALESCE(excluded.gamertag, gamertag), platform = COALESCE(excluded.platform, platform), last_seen = excluded.last_seen`),
    getSeen: db.prepare('SELECT * FROM roster_seen WHERE xuid = ?'),
    seenByGamertag: db.prepare('SELECT * FROM roster_seen WHERE lower(gamertag) = lower(?) ORDER BY last_seen DESC LIMIT 1'),
    searchSeen: db.prepare("SELECT * FROM roster_seen WHERE gamertag LIKE ? ESCAPE '\\' ORDER BY last_seen DESC LIMIT 25"),

    openSession: db.prepare('INSERT INTO sessions (xuid, joined_at) VALUES (?, ?)'),
    closeSession: db.prepare('UPDATE sessions SET left_at = ? WHERE xuid = ? AND left_at IS NULL'),
    closeAllSessions: db.prepare('UPDATE sessions SET left_at = ? WHERE left_at IS NULL'),
    // After a crash: close sessions left open at the last time the bot was
    // known to be alive, never before the session started.
    closeDanglingSessions: db.prepare('UPDATE sessions SET left_at = MAX(joined_at, ?) WHERE left_at IS NULL'),
    // Milliseconds played between `since` and `now`, clipping sessions that
    // straddle either edge. Open sessions count up to `now`.
    playtimeSince: db.prepare(`SELECT COALESCE(SUM(MAX(0, MIN(COALESCE(left_at, @now), @now) - MAX(joined_at, @since))), 0) AS ms
      FROM sessions WHERE xuid = @xuid`),
    lastLeft: db.prepare('SELECT MAX(left_at) AS at FROM sessions WHERE xuid = ?'),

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
    now,

    // True while the file is present and answers a query (/mc status).
    healthy () {
      try {
        if (!inMemory && !fs.existsSync(dbPath)) return false
        db.prepare('SELECT COUNT(*) FROM feed_state').get()
        return true
      } catch {
        return false
      }
    },

    getState (key) { return q.getState.get(key)?.value ?? null },
    setState (key, value) { q.setState.run(key, value == null ? null : String(value)) },
    getFeedState (key) { return q.getFeedState.get(key)?.value ?? null },
    setFeedState (key, value) { q.setFeedState.run(key, value == null ? null : String(value)) },

    transaction (fn) { return db.transaction(fn)() },
    close () { db.close() },
  }
}

module.exports = { openDb }

'use strict'

// Reads and validates every setting from the environment (spec section 10).
// Secrets stay in .env; nothing here is logged.

const FEED_KINDS = ['first_join', 'milestone', 'member_post', 'screenshot']

function str (env, key, def = '') {
  const v = env[key]
  return v === undefined || v === '' ? def : String(v).trim()
}

function int (env, key, def, { min = -Infinity, max = Infinity } = {}) {
  const raw = str(env, key, '')
  if (raw === '') return def
  const n = Number(raw)
  if (!Number.isInteger(n)) throw new Error(`${key} must be a whole number, got "${raw}"`)
  if (n < min || n > max) throw new Error(`${key} must be between ${min} and ${max}, got ${n}`)
  return n
}

function bool (env, key, def) {
  const raw = str(env, key, '').toLowerCase()
  if (raw === '') return def
  if (['true', '1', 'yes', 'on'].includes(raw)) return true
  if (['false', '0', 'no', 'off'].includes(raw)) return false
  throw new Error(`${key} must be true or false, got "${raw}"`)
}

function list (env, key, def = []) {
  const raw = str(env, key, '')
  if (raw === '') return def
  return raw.split(',').map(s => s.trim()).filter(Boolean)
}

function oneOf (env, key, allowed, def) {
  const v = str(env, key, def)
  if (!allowed.includes(v)) throw new Error(`${key} must be one of ${allowed.join(', ')}, got "${v}"`)
  return v
}

function timeZone (env, key, def) {
  const zone = str(env, key, def)
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
  } catch {
    throw new Error(`${key} must be an IANA time zone such as America/New_York, got "${zone}"`)
  }
  return zone
}

const SNOWFLAKE = /^\d{17,20}$/

function snowflakes (env, key, { required = false } = {}) {
  const ids = list(env, key)
  if (required && ids.length === 0) throw new Error(`${key} is required`)
  for (const id of ids) if (!SNOWFLAKE.test(id)) throw new Error(`${key} has an invalid Discord id "${id}"`)
  return ids
}

function loadConfig (env = process.env) {
  const feedKinds = list(env, 'FEED_KINDS', FEED_KINDS)
  for (const k of feedKinds) if (!FEED_KINDS.includes(k)) throw new Error(`FEED_KINDS has unknown kind "${k}"`)

  if (list(env, 'GUILD_ID').length > 1) throw new Error('GUILD_ID takes one server id (Vice Gamers), not a list')
  if (str(env, 'ALLOWED_GUILD_IDS')) throw new Error('ALLOWED_GUILD_IDS was replaced by GUILD_ID (the Vice Gamers server id only)')

  const cfg = {
    discordToken: str(env, 'DISCORD_TOKEN'),
    discordClientId: str(env, 'DISCORD_CLIENT_ID'),
    // The Vice Gamers server. The bot works in this one server only.
    guildId: snowflakes(env, 'GUILD_ID', { required: true })[0],
    minecraftChannelId: snowflakes(env, 'MINECRAFT_CHANNEL_ID', { required: true })[0],
    staffLogChannelId: snowflakes(env, 'STAFF_LOG_CHANNEL_ID', { required: true })[0],
    staffRoleIds: snowflakes(env, 'STAFF_ROLE_IDS'),
    // Optional. Channel for the live player list message; empty = off.
    playerlistChannelId: snowflakes(env, 'PLAYERLIST_CHANNEL_ID')[0] ?? null,

    realmId: str(env, 'REALM_ID'),
    realmInviteCode: str(env, 'REALM_INVITE_CODE'),
    observerAuthDir: str(env, 'OBSERVER_AUTH_DIR'),
    ownerAuthDir: str(env, 'OWNER_AUTH_DIR'),
    // Which account reads the Realm player list in Mode B. Decided by spike S6.
    restCredential: oneOf(env, 'REST_CREDENTIAL', ['observer', 'owner'], 'observer'),

    botMode: oneOf(env, 'BOT_MODE', ['observer', 'rest'], 'observer'),
    webrtcBackend: oneOf(env, 'WEBRTC_BACKEND', ['werift', 'wrtc', 'auto'], 'auto'),
    rosterPollSeconds: int(env, 'ROSTER_POLL_SECONDS', 30, { min: 15 }),

    rejoinQuietSeconds: int(env, 'REJOIN_QUIET_SECONDS', 120, { min: 0 }),
    joinBatchSeconds: int(env, 'JOIN_BATCH_SECONDS', 3, { min: 0 }),
    announceLeaves: bool(env, 'ANNOUNCE_LEAVES', false),

    feedSource: str(env, 'FEED_SOURCE'),
    feedPollSeconds: int(env, 'FEED_POLL_SECONDS', 60, { min: 30 }),
    feedKinds,
    feedBackfillCount: int(env, 'FEED_BACKFILL_COUNT', 0, { min: 0, max: 25 }),
    feedAlertAfterFailures: int(env, 'FEED_ALERT_AFTER_FAILURES', 5, { min: 1 }),
    feedMaxEventsPerHour: int(env, 'FEED_MAX_EVENTS_PER_HOUR', 30, { min: 1 }),
    feedReviewMemberPosts: bool(env, 'FEED_REVIEW_MEMBER_POSTS', false),
    feedAllowLinks: bool(env, 'FEED_ALLOW_LINKS', false),
    feedMaxTextChars: int(env, 'FEED_MAX_TEXT_CHARS', 500, { min: 1, max: 2000 }),
    feedMaxImageBytes: int(env, 'FEED_MAX_IMAGE_BYTES', 8_000_000, { min: 1 }),
    feedImageHostAllowlist: list(env, 'FEED_IMAGE_HOST_ALLOWLIST').map(h => h.toLowerCase()),
    feedImageAuthHosts: list(env, 'FEED_IMAGE_AUTH_HOSTS').map(h => h.toLowerCase()),

    // Realm post ("how to join" message): its channel and invite link come from
    // Django admin through api.vicers.net/api/bot-config/. BOT_API_SECRET is the
    // same shared secret the Vice Verify Bot uses. Empty = Realm post off.
    botApiSecret: str(env, 'BOT_API_SECRET'),
    realmPostHour: int(env, 'REALM_POST_HOUR', 18, { min: 0, max: 23 }),
    realmPostTz: timeZone(env, 'REALM_POST_TZ', 'America/New_York'),

    dbPath: str(env, 'DB_PATH'),
  }

  if (!cfg.dbPath) throw new Error('DB_PATH is required')
  if (cfg.botMode === 'rest' && !cfg.realmId) throw new Error('REALM_ID is required when BOT_MODE=rest')
  return cfg
}

module.exports = { loadConfig, FEED_KINDS }

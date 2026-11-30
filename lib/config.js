'use strict'

// Reads and validates every setting from the environment (spec section 10).
// Secrets stay in .env; nothing here is logged.

const FEED_KINDS = ['first_join', 'milestone', 'member_post', 'screenshot']
const ENFORCEMENT_MODES = ['off', 'dry-run', 'on']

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

  const cfg = {
    discordToken: str(env, 'DISCORD_TOKEN'),
    discordClientId: str(env, 'DISCORD_CLIENT_ID'),
    allowedGuildIds: snowflakes(env, 'ALLOWED_GUILD_IDS', { required: true }),
    minecraftChannelId: snowflakes(env, 'MINECRAFT_CHANNEL_ID', { required: true })[0],
    staffLogChannelId: snowflakes(env, 'STAFF_LOG_CHANNEL_ID', { required: true })[0],
    staffRoleIds: snowflakes(env, 'STAFF_ROLE_IDS'),

    realmId: str(env, 'REALM_ID'),
    realmInviteCode: str(env, 'REALM_INVITE_CODE'),
    observerAuthDir: str(env, 'OBSERVER_AUTH_DIR'),
    ownerAuthDir: str(env, 'OWNER_AUTH_DIR'),
    // Which credential the REST wrapper uses. Decided by spike S4 (D7).
    // Never removed: other bots, staff alts. The Realm owner and the observer are always exempt.
    exemptXuids: list(env, 'EXEMPT_XUIDS').map(x => {
      if (!/^\d{1,20}$/.test(x)) throw new Error(`EXEMPT_XUIDS has an invalid XUID "${x}"`)
      return x
    }),
    restCredential: oneOf(env, 'REST_CREDENTIAL', ['observer', 'owner'], 'observer'),

    botMode: oneOf(env, 'BOT_MODE', ['observer', 'rest'], 'observer'),
    webrtcBackend: oneOf(env, 'WEBRTC_BACKEND', ['werift', 'wrtc', 'auto'], 'auto'),
    rosterPollSeconds: int(env, 'ROSTER_POLL_SECONDS', 30, { min: 15 }),

    enforcementMode: oneOf(env, 'ENFORCEMENT_MODE', ENFORCEMENT_MODES, 'off'),
    graceSeconds: int(env, 'GRACE_SECONDS', 180, { min: 30 }),
    ingameNotice: bool(env, 'INGAME_NOTICE', true),
    banAfterRemovals: int(env, 'BAN_AFTER_REMOVALS', 3, { min: 0 }),
    removeOnLeave: bool(env, 'REMOVE_ON_LEAVE', true),
    sweepRemove: bool(env, 'SWEEP_REMOVE', false),
    maxRemovalsPerHour: int(env, 'MAX_REMOVALS_PER_HOUR', 8, { min: 1 }),
    maxPendingUnlinked: int(env, 'MAX_PENDING_UNLINKED', 15, { min: 1 }),
    startupQuietSeconds: int(env, 'STARTUP_QUIET_SECONDS', 20, { min: 0 }),
    rejoinQuietSeconds: int(env, 'REJOIN_QUIET_SECONDS', 120, { min: 0 }),
    joinBatchSeconds: int(env, 'JOIN_BATCH_SECONDS', 3, { min: 0 }),
    announceLeaves: bool(env, 'ANNOUNCE_LEAVES', false),
    announceUnlinked: bool(env, 'ANNOUNCE_UNLINKED', true),

    feedSource: str(env, 'FEED_SOURCE'),
    feedPollSeconds: int(env, 'FEED_POLL_SECONDS', 60, { min: 30 }),
    feedKinds,
    feedBackfillCount: int(env, 'FEED_BACKFILL_COUNT', 0, { min: 0, max: 25 }),
    feedAlertAfterFailures: int(env, 'FEED_ALERT_AFTER_FAILURES', 5, { min: 1 }),
    feedMaxEventsPerHour: int(env, 'FEED_MAX_EVENTS_PER_HOUR', 30, { min: 1 }),
    feedMemberPostsRequireLink: bool(env, 'FEED_MEMBER_POSTS_REQUIRE_LINK', true),
    feedReviewMemberPosts: bool(env, 'FEED_REVIEW_MEMBER_POSTS', false),
    feedAllowLinks: bool(env, 'FEED_ALLOW_LINKS', false),
    feedMaxTextChars: int(env, 'FEED_MAX_TEXT_CHARS', 500, { min: 1, max: 2000 }),
    feedMaxImageBytes: int(env, 'FEED_MAX_IMAGE_BYTES', 8_000_000, { min: 1 }),
    feedImageHostAllowlist: list(env, 'FEED_IMAGE_HOST_ALLOWLIST').map(h => h.toLowerCase()),
    feedImageAuthHosts: list(env, 'FEED_IMAGE_AUTH_HOSTS').map(h => h.toLowerCase()),

    linkCodeTtlMinutes: int(env, 'LINK_CODE_TTL_MINUTES', 10, { min: 1, max: 60 }),
    reconcileCron: str(env, 'RECONCILE_CRON', '30 3 * * *'),
    dbPath: str(env, 'DB_PATH'),
  }

  if (!cfg.dbPath) throw new Error('DB_PATH is required')
  return cfg
}

module.exports = { loadConfig, FEED_KINDS, ENFORCEMENT_MODES }

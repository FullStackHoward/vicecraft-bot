'use strict'

// Playtime and last-seen answers from the bot's own session records
// (the `sessions` and `roster_seen` tables the bridge writes). Only time the
// bot was watching counts: while it is down or disconnected nothing is
// recorded, so totals are a floor, not an exact figure.

const DAY = 24 * 3600 * 1000

function createActivity ({ db, roster, now = Date.now }) {
  const { q } = db

  // Accepts an autocomplete value (an XUID) or a typed gamertag.
  function findPlayer (value) {
    const v = String(value ?? '').trim()
    if (!v) return null
    if (/^\d{8,20}$/.test(v)) return q.getSeen.get(v) ?? q.seenByGamertag.get(v) ?? null
    return q.seenByGamertag.get(v) ?? null
  }

  // { online: true, since } | { online: false, at } | { online: false, at: null }
  function lastSeen (xuid) {
    const live = roster.get(xuid)
    if (live) return { online: true, since: live.joinedAt }
    const left = q.lastLeft.get(String(xuid))?.at ?? null
    if (left != null) return { online: false, at: left }
    // Seen at a join but no session closed yet (should not normally happen).
    return { online: false, at: q.getSeen.get(String(xuid))?.last_seen ?? null }
  }

  function playtime (xuid, { days = null } = {}) {
    const at = now()
    const since = days == null ? 0 : at - days * DAY
    return q.playtimeSince.get({ xuid: String(xuid), since, now: at }).ms
  }

  // Close sessions a crash left open, at the last heartbeat (index.js).
  function recoverAfterCrash () {
    const lastAlive = Number(db.getState('last_alive'))
    q.closeDanglingSessions.run(Number.isFinite(lastAlive) && lastAlive > 0 ? lastAlive : now())
  }

  function heartbeat () { db.setState('last_alive', now()) }

  return { findPlayer, lastSeen, playtime, recoverAfterCrash, heartbeat }
}

// "3h 20m", "45m", "under a minute"
function formatDuration (ms) {
  const minutes = Math.floor(ms / 60000)
  if (minutes < 1) return 'under a minute'
  const d = Math.floor(minutes / 1440)
  const h = Math.floor((minutes % 1440) / 60)
  const m = minutes % 60
  return [d && `${d}d`, h && `${h}h`, m && `${m}m`].filter(Boolean).join(' ')
}

module.exports = { createActivity, formatDuration }

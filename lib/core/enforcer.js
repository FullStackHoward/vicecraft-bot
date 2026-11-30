'use strict'

const { sanitizeName: n } = require('../discord/format')

// Removes Realm joiners who are not in our Discord (spec 5.2).
//
// This file holds the ONLY calls to rest.removePlayer and rest.banPlayer
// (acceptance check 1). Every path to them goes through `removeNow`, which
// applies the safety rails in this order:
//   database healthy -> never-act list -> mode -> circuit breaker.
//
// Order of evaluation for a player (spec "Join-time evaluation"):
//   1 observer itself: ignore      2 exempt or owner: allow
//   3 linked + in an allowed guild: allow (membership unknown: allow + alert)
//   4 otherwise grace timer, optional in-game notice
//   5 at the deadline re-check 2 and 3, then act per ENFORCEMENT_MODE

const HOUR = 3600 * 1000
const DAY = 24 * HOUR

function createEnforcer ({
  db, cfg, rest, links, membership, staff,
  isOnline = () => true,
  sendIngameNotice = null,
  now = Date.now,
  timers = { setTimeout, clearTimeout },
}) {
  const { q } = db
  const pending = new Map() // xuid -> { timer, gamertag, deadline }
  let selfXuid = null
  let ownerXuid = null
  let connectedAt = 0
  let massPendingAlerted = false

  // ---- mode -------------------------------------------------------------

  // A database created on this boot may be a lost one, so it never starts
  // stricter than dry-run until a human sets the mode (spec "Fail closed").
  if (db.getState('enforcement_mode') == null) {
    let initial = cfg.enforcementMode
    if (db.createdThisBoot && initial === 'on') {
      initial = 'dry-run'
      staff.alert('Database file was created on this start, so enforcement starts in dry-run. Use /mc enforcement to turn it on once links look right.')
    }
    db.setState('enforcement_mode', initial)
  }

  function getMode () {
    const m = db.getState('enforcement_mode')
    return ['off', 'dry-run', 'on'].includes(m) ? m : 'off'
  }

  function setMode (mode, actor, reason = 'staff command') {
    if (!['off', 'dry-run', 'on'].includes(mode)) throw new Error(`bad mode ${mode}`)
    const before = getMode()
    db.setState('enforcement_mode', mode)
    if (mode === 'on') db.setState('breaker_tripped_at', null)
    db.logAction({ kind: 'mode_change', reason: `${before} -> ${mode}: ${reason}`, actor: actor ?? 'system', result: 'ok' })
    staff.log(`Enforcement mode ${before} -> **${mode}** (${reason}${actor ? `, by <@${actor}>` : ''})`)
    return before
  }

  function setSelf (xuid) { selfXuid = xuid == null ? null : String(xuid) }
  function setOwner (xuid) { ownerXuid = xuid == null ? null : String(xuid) }

  // Called after each (re)connect; removals wait STARTUP_QUIET_SECONDS.
  function markConnected () { connectedAt = now() }

  function neverAct (xuid) {
    xuid = String(xuid)
    return xuid === selfXuid || xuid === ownerXuid || !!q.isExempt.get(xuid)
  }

  // ---- evaluation -------------------------------------------------------

  // 'allow' | 'pending'. Never throws.
  async function allowed (xuid) {
    if (neverAct(xuid)) return { allow: true, why: 'exempt' }
    const link = links.getByXuid(xuid)
    if (!link) return { allow: false, why: 'unlinked' }
    const result = await membership.check(link.discord_id)
    if (result === 'member') return { allow: true, why: 'member', link }
    if (result === 'unknown') {
      staff.alert(`Could not check Discord membership for linked player ${n(link.gamertag)}. Allowed them in (fail open).`)
      db.logAction({ kind: 'fail_open', xuid, gamertag: link.gamertag, reason: 'membership check failed', actor: 'system', result: 'allowed' })
      return { allow: true, why: 'fail_open', link }
    }
    return { allow: false, why: 'left_discord', link }
  }

  // Entry point for every join, and for players found online at baseline.
  async function evaluate (player, { notify = true } = {}) {
    const xuid = String(player.xuid)
    if (xuid === selfXuid) return 'ignored'
    if (!db.healthy()) {
      staff.alert(`Database unavailable. Not evaluating ${n(player.gamertag || xuid)}; enforcement is paused.`)
      return 'db_unhealthy'
    }
    const res = await allowed(xuid)
    if (res.allow) { cancel(xuid); return 'allowed' }
    if (pending.has(xuid)) return 'pending'

    const deadline = now() + cfg.graceSeconds * 1000
    const timer = timers.setTimeout(() => { onDeadline(xuid).catch(err => staff.alert(`Enforcement error: ${err.message}`)) }, cfg.graceSeconds * 1000)
    timer?.unref?.()
    pending.set(xuid, { timer, gamertag: player.gamertag, deadline })
    if (pending.size <= cfg.maxPendingUnlinked) massPendingAlerted = false // a later flood alerts again
    if (notify && cfg.ingameNotice && sendIngameNotice && getMode() !== 'off') {
      try { sendIngameNotice(player) } catch { /* notice is best effort */ }
    }
    return 'pending'
  }

  function cancel (xuid) {
    const p = pending.get(String(xuid))
    if (!p) return false
    timers.clearTimeout(p.timer)
    pending.delete(String(xuid))
    if (pending.size <= cfg.maxPendingUnlinked) massPendingAlerted = false
    return true
  }

  async function onDeadline (xuid) {
    const entry = pending.get(xuid)
    if (!entry) return
    // Mass-pending guard counts everyone still waiting, this player included.
    // When it trips, the whole batch is skipped at once: dropping players one
    // at a time would shrink the count and let the rest through.
    if (pending.size > cfg.maxPendingUnlinked) {
      if (!massPendingAlerted) {
        massPendingAlerted = true
        staff.alert(`${pending.size} unlinked players are waiting at once (limit ${cfg.maxPendingUnlinked}). Enforcement skipped for all of them; check the roster and database.`)
        db.logAction({ kind: 'mass_pending_skip', reason: `${pending.size} pending`, actor: 'system', result: 'skipped' })
      }
      for (const p of pending.values()) timers.clearTimeout(p.timer)
      pending.clear()
      return
    }
    // Quiet start: wait until the roster has been stable after a connect.
    const quietUntil = connectedAt + cfg.startupQuietSeconds * 1000
    if (now() < quietUntil) {
      const wait = quietUntil - now()
      entry.timer = timers.setTimeout(() => { onDeadline(xuid).catch(err => staff.alert(`Enforcement error: ${err.message}`)) }, wait)
      entry.timer?.unref?.()
      return
    }
    pending.delete(xuid)
    if (!isOnline(xuid)) return
    const res = await allowed(xuid)
    if (res.allow) return
    await removeNow(xuid, entry.gamertag, res.why === 'left_discord' ? 'linked member is not in an allowed Discord server' : 'not linked to a Discord member', 'system')
  }

  // ---- the only removal path -------------------------------------------

  async function removeNow (xuid, gamertag, reason, actor) {
    xuid = String(xuid)
    if (!db.healthy()) {
      staff.alert(`Database unavailable. Did not remove ${n(gamertag || xuid)}. Enforcement is paused until the database is back.`)
      return 'db_unhealthy'
    }
    if (neverAct(xuid)) return 'exempt'
    const mode = getMode()
    if (mode === 'off') return 'off'
    if (mode === 'dry-run') {
      db.logAction({ kind: 'dryrun_remove', xuid, gamertag, reason, actor, result: 'dry-run' })
      staff.log(`[dry-run] Would remove **${n(gamertag || xuid)}**: ${reason}`)
      return 'dry-run'
    }

    const removedLastHour = q.countActionsSince.get('remove', now() - HOUR).n
    if (removedLastHour >= cfg.maxRemovalsPerHour) {
      db.setState('breaker_tripped_at', now())
      db.logAction({ kind: 'breaker_trip', xuid, gamertag, reason: `${removedLastHour} removals in the last hour`, actor: 'system', result: 'tripped' })
      setMode('dry-run', null, `circuit breaker: ${removedLastHour} removals in an hour`)
      staff.alert(`Circuit breaker tripped after ${removedLastHour} removals in an hour. Enforcement is now dry-run; a staff member must turn it back on with /mc enforcement.`)
      db.logAction({ kind: 'dryrun_remove', xuid, gamertag, reason, actor, result: 'dry-run' })
      return 'breaker'
    }

    try {
      await rest.removePlayer(xuid)
    } catch (err) {
      db.logAction({ kind: 'remove', xuid, gamertag, reason, actor, result: `error: ${err.message}`.slice(0, 300) })
      staff.alert(`Removing ${n(gamertag || xuid)} failed: ${err.message}`)
      return 'error'
    }
    db.logAction({ kind: 'remove', xuid, gamertag, reason, actor, result: 'ok' })
    q.addRemoval.run(xuid, now())
    q.purgeRemovals.run(now() - 7 * DAY)
    staff.log(`Removed **${n(gamertag || xuid)}** from the Realm: ${reason}`)

    if (cfg.banAfterRemovals > 0) {
      const recent = q.countRemovals.get(xuid, now() - DAY).n
      if (recent >= cfg.banAfterRemovals && q.lastBanState.get(xuid)?.kind !== 'ban') {
        try {
          await rest.banPlayer(xuid)
          db.logAction({ kind: 'ban', xuid, gamertag, reason: `${recent} removals in 24 hours`, actor: 'system', result: 'ok' })
          staff.log(`Banned **${n(gamertag || xuid)}** after ${recent} removals in 24 hours. Linking unbans them automatically.`)
        } catch (err) {
          db.logAction({ kind: 'ban', xuid, gamertag, reason: `${recent} removals in 24 hours`, actor: 'system', result: `error: ${err.message}`.slice(0, 300) })
          staff.alert(`Banning ${n(gamertag || xuid)} failed: ${err.message}`)
        }
      }
    }
    return 'removed'
  }

  async function unban (xuid, gamertag, actor, reason = 'staff command') {
    xuid = String(xuid)
    try {
      await rest.unbanPlayer(xuid)
    } catch (err) {
      db.logAction({ kind: 'unban', xuid, gamertag, reason, actor, result: `error: ${err.message}`.slice(0, 300) })
      return { ok: false, error: err.message }
    }
    db.logAction({ kind: 'unban', xuid, gamertag, reason, actor, result: 'ok' })
    staff.log(`Unbanned **${n(gamertag || xuid)}** (${reason})`)
    return { ok: true }
  }

  // ---- other triggers ---------------------------------------------------

  // A successful link cancels the grace timer and lifts an earlier ban.
  async function onLinked (xuid, gamertag) {
    cancel(xuid)
    if (q.lastBanState.get(String(xuid))?.kind === 'ban') {
      await unban(xuid, gamertag, 'system', 'player linked')
    }
  }

  // guildMemberRemove for a linked user who is no longer in ANY allowed guild.
  async function onDiscordLeave (discordId) {
    if (!cfg.removeOnLeave) return 'disabled'
    const link = links.getByDiscord(discordId)
    if (!link) return 'not_linked'
    const still = await membership.check(discordId)
    if (still !== 'not_member') {
      if (still === 'unknown') staff.alert(`Could not confirm that <@${discordId}> left every allowed server. Kept their link.`)
      return 'kept'
    }
    links.unlink(discordId)
    db.logAction({ kind: 'unlink', xuid: link.xuid, gamertag: link.gamertag, reason: 'left Discord', actor: 'system', result: 'ok' })
    staff.log(`${n(link.gamertag)} (<@${discordId}>) left Discord; link deleted.`)
    return removeNow(link.xuid, link.gamertag, 'left every allowed Discord server', 'system')
  }

  function status () {
    return {
      mode: getMode(),
      pending: [...pending.entries()].map(([xuid, p]) => ({ xuid, gamertag: p.gamertag, deadline: p.deadline })),
      breakerTrippedAt: Number(db.getState('breaker_tripped_at')) || null,
      lastRemoval: q.lastAction.get('remove') ?? null,
      removalsLastHour: q.countActionsSince.get('remove', now() - HOUR).n,
    }
  }

  function stop () {
    for (const p of pending.values()) timers.clearTimeout(p.timer)
    pending.clear()
  }

  return { evaluate, cancel, onLinked, onDiscordLeave, removeNow, unban, getMode, setMode, setSelf, setOwner, markConnected, status, stop, neverAct }
}

module.exports = { createEnforcer }

'use strict'

// Connects a Realm source (Mode A observer session or Mode B REST poller) to
// the roster, the database and join announcements. Mode A emits the events
// documented in lib/realm/session.js; Mode B emits 'poll' instead of
// add/remove/ready. The bot only watches: nothing here acts on the Realm.

const DOWN_ALERT_MS = 5 * 60 * 1000

// `onChange` runs after anything that changes who is online or whether the
// Realm is visible (the live player list listens to it).
function createBridge ({ db, roster, announcer, staff, source, onChange = () => {}, now = Date.now, timers = { setTimeout, clearTimeout } }) {
  const { q } = db
  let connected = false
  let connectedAt = null
  let downTimer = null

  function seen (p) {
    q.upsertSeen.run({ xuid: String(p.xuid), gamertag: p.gamertag || null, platform: p.platform == null ? null : String(p.platform), at: now() })
  }

  function onJoin ({ player, quiet }) {
    seen(player)
    q.openSession.run(player.xuid, now())
    announcer.join(player, { quiet })
  }

  function onLeave ({ player }) {
    q.closeSession.run(now(), player.xuid)
    announcer.leave(player)
  }

  function handle (ev) {
    if (!ev) return
    if (ev.type === 'join') onJoin(ev)
    else if (ev.type === 'leave') onLeave(ev)
    notify()
  }

  function notify () {
    try { onChange() } catch (err) { staff.alert(`Roster listener failed: ${err.message}`) }
  }

  // Baseline over: whoever is already online is recorded but not announced.
  function finishBaseline () {
    const present = roster.endBaseline()
    q.closeAllSessions.run(now())
    for (const p of present) { seen(p); q.openSession.run(p.xuid, now()) }
    connected = true
    connectedAt = now()
    if (downTimer) { timers.clearTimeout(downTimer); downTimer = null }
    notify()
  }

  function goDown (reason) {
    const wasConnected = connected
    connected = false
    roster.clear()
    q.closeAllSessions.run(now())
    announcer.reset()
    notify()
    if (wasConnected && !downTimer) {
      downTimer = timers.setTimeout(() => {
        downTimer = null
        if (!connected) staff.alert(`Lost the Realm for more than 5 minutes. Last reason: ${reason ?? 'unknown'}`)
      }, DOWN_ALERT_MS)
      downTimer?.unref?.()
    }
  }

  // ---- Mode A events ----
  source.on('baseline', () => { roster.beginBaseline() })
  source.on('self', ({ xuid }) => { roster.setSelf(xuid) })
  source.on('add', rec => {
    if (roster.inBaseline()) { roster.add(rec); return }
    handle(roster.add(rec))
  })
  source.on('remove', rec => handle(roster.remove(rec)))
  source.on('ready', finishBaseline)
  source.on('down', ({ reason } = {}) => goDown(reason))

  // ---- Mode B events ----
  source.on('poll', ({ online, baseline }) => {
    if (baseline || !connected) {
      roster.beginBaseline()
      for (const p of online) roster.add(p)
      finishBaseline()
      return
    }
    for (const ev of roster.replaceAll(online)) handle(ev)
  })

  return {
    connected: () => connected,
    connectedAt: () => connectedAt,
  }
}

module.exports = { createBridge }

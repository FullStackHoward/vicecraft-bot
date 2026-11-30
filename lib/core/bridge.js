'use strict'

// Connects a Realm source (Mode A observer session or Mode B REST poller) to
// the roster, the database, announcements, linking and enforcement. Both
// sources emit the events documented in lib/realm/session.js; Mode B emits
// 'poll' instead of add/remove/ready.

const { sanitizeName: n } = require('../discord/format')

const DOWN_ALERT_MS = 5 * 60 * 1000

function createBridge ({ db, cfg, roster, announcer, enforcer, links, staff, source, notifyLinked = async () => {}, now = Date.now, timers = { setTimeout, clearTimeout } }) {
  const { q } = db
  let connected = false
  let connectedAt = null
  let downTimer = null

  function isKnown (xuid) {
    return !!links.getByXuid(xuid) || enforcer.neverAct(xuid)
  }

  function seen (p) {
    q.upsertSeen.run({ xuid: String(p.xuid), gamertag: p.gamertag || null, platform: p.platform == null ? null : String(p.platform), at: now() })
  }

  function onJoin ({ player, quiet }) {
    seen(player)
    q.openSession.run(player.xuid, now())
    announcer.join(player, { quiet })
    enforcer.evaluate(player).catch(err => staff.alert(`Enforcement error for ${n(player.gamertag)}: ${err.message}`))
  }

  function onLeave ({ player }) {
    q.closeSession.run(now(), player.xuid)
    announcer.leave(player)
    enforcer.cancel(player.xuid)
  }

  function handle (ev) {
    if (!ev) return
    if (ev.type === 'join') onJoin(ev)
    else if (ev.type === 'leave') onLeave(ev)
  }

  // Baseline over: rebuild sessions, re-evaluate everyone quietly (no
  // announcements), and start the quiet-start window.
  function finishBaseline () {
    const present = roster.endBaseline()
    q.closeAllSessions.run(now())
    for (const p of present) { seen(p); q.openSession.run(p.xuid, now()) }
    connected = true
    connectedAt = now()
    if (downTimer) { timers.clearTimeout(downTimer); downTimer = null }
    enforcer.markConnected()
    for (const p of present) {
      enforcer.evaluate(p).catch(err => staff.alert(`Enforcement error for ${n(p.gamertag)}: ${err.message}`))
    }
  }

  function goDown (reason) {
    const wasConnected = connected
    connected = false
    roster.clear()
    q.closeAllSessions.run(now())
    announcer.reset()
    enforcer.stop()
    if (wasConnected && !downTimer) {
      downTimer = timers.setTimeout(() => {
        downTimer = null
        if (!connected) staff.alert(`Lost the Realm for more than 5 minutes. Last reason: ${reason ?? 'unknown'}`)
      }, DOWN_ALERT_MS)
      downTimer?.unref?.()
    }
  }

  async function onChat (msg) {
    const res = links.redeemFromChat(msg, name => roster.findByName(name)?.xuid ?? null)
    if (!res) return
    if (!res.ok) {
      if (res.reason === 'expired') source.say(`${msg.senderName}, that code has expired. Run /mc link in Discord again.`)
      else if (res.reason === 'xuid_taken') staff.log(`${n(msg.senderName)} typed a valid code, but their XUID is already linked to another Discord user.`)
      return
    }
    db.logAction({ kind: 'link', xuid: res.xuid, gamertag: res.gamertag, reason: 'chat code', actor: res.discordId, result: 'ok' })
    source.say(`${res.gamertag} is now linked to Discord. Welcome!`)
    staff.log(`${n(res.gamertag)} linked to <@${res.discordId}> with a chat code.`)
    await enforcer.onLinked(res.xuid, res.gamertag)
    announcer.linked(res.xuid)
    await notifyLinked(res).catch(() => {})
  }

  // ---- Mode A events ----
  source.on('baseline', () => { roster.beginBaseline() })
  source.on('self', ({ xuid }) => { roster.setSelf(xuid); enforcer.setSelf(xuid) })
  source.on('add', rec => {
    if (roster.inBaseline()) { roster.add(rec); return }
    handle(roster.add(rec))
  })
  source.on('remove', rec => handle(roster.remove(rec)))
  source.on('ready', finishBaseline)
  source.on('chat', msg => { onChat(msg).catch(err => staff.alert(`Link error: ${err.message}`)) })
  source.on('down', ({ reason } = {}) => goDown(reason))

  // ---- Mode B events ----
  source.on('poll', ({ online, realm, baseline }) => {
    if (realm?.ownerXuid) enforcer.setOwner(realm.ownerXuid)
    if (baseline || !connected) {
      roster.beginBaseline()
      for (const p of online) roster.add(p)
      finishBaseline()
      return
    }
    for (const ev of roster.replaceAll(online)) handle(ev)
  })

  return {
    isKnown,
    connected: () => connected,
    connectedAt: () => connectedAt,
    sendNotice (player) {
      source.say(`${player.gamertag}, this Realm is for Vice Discord members. Run /mc link in the Vice Discord and type the code here, or you will be removed in ${Math.round(cfg.graceSeconds / 60)} minutes.`)
    },
  }
}

module.exports = { createBridge }

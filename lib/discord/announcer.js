'use strict'

// Join announcements in #minecraft (spec 5.1 F1). Joins are batched for
// JOIN_BATCH_SECONDS and posted as one line. Gamertags only, as plain text.
//
// With ANNOUNCE_UNLINKED=false an unlinked player is held back; if they link
// while still online, they are announced at that moment.

const { sanitizeName, formatJoinLine } = require('./format')

const COLOR = 0x5aa83c

function createAnnouncer ({ cfg, send, isKnown, onlineCount, timers = { setTimeout, clearTimeout } }) {
  let batch = []
  let timer = null
  const held = new Map() // xuid -> player

  function embed (description) {
    return { embeds: [{ description, color: COLOR, footer: { text: `${onlineCount()} online` } }] }
  }

  async function flush () {
    timer = null
    const players = batch
    batch = []
    const names = players.map(p => sanitizeName(p.gamertag || 'Someone', 32))
    const line = formatJoinLine(names)
    if (line) await send(embed(line)).catch(() => {})
  }

  function queue (player) {
    batch.push(player)
    if (cfg.joinBatchSeconds === 0) return flush()
    if (!timer) {
      timer = timers.setTimeout(() => { flush() }, cfg.joinBatchSeconds * 1000)
      timer?.unref?.()
    }
  }

  // `quiet` = rejoin inside REJOIN_QUIET_SECONDS.
  function join (player, { quiet = false } = {}) {
    if (quiet) return
    if (!cfg.announceUnlinked && !isKnown(player.xuid)) {
      held.set(String(player.xuid), player)
      return
    }
    return queue(player)
  }

  function leave (player) {
    held.delete(String(player.xuid))
    batch = batch.filter(p => p.xuid !== player.xuid)
    if (!cfg.announceLeaves) return
    return send(embed(`${sanitizeName(player.gamertag || 'Someone', 32)} left the Realm`)).catch(() => {})
  }

  function linked (xuid) {
    const p = held.get(String(xuid))
    if (!p) return
    held.delete(String(xuid))
    return queue(p)
  }

  function reset () {
    batch = []
    held.clear()
    if (timer) timers.clearTimeout(timer)
    timer = null
  }

  return { join, leave, linked, reset, flush }
}

module.exports = { createAnnouncer }

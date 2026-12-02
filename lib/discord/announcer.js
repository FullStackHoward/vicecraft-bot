'use strict'

// Join announcements in #minecraft (spec 5.1 F1). Joins are batched for
// JOIN_BATCH_SECONDS and posted as one line. Gamertags only, as plain text.

const { sanitizeName, formatJoinLine } = require('./format')

const COLOR = 0x5aa83c

function createAnnouncer ({ cfg, send, onlineCount, timers = { setTimeout, clearTimeout } }) {
  let batch = []
  let timer = null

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
    return queue(player)
  }

  function leave (player) {
    batch = batch.filter(p => p.xuid !== player.xuid)
    if (!cfg.announceLeaves) return
    return send(embed(`${sanitizeName(player.gamertag || 'Someone', 32)} left the Realm`)).catch(() => {})
  }

  function reset () {
    batch = []
    if (timer) timers.clearTimeout(timer)
    timer = null
  }

  return { join, leave, reset, flush }
}

module.exports = { createAnnouncer }

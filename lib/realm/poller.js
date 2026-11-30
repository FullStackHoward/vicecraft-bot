'use strict'

// Mode B: no game client. Poll the Realm's player list over REST and diff it
// (spec 3, "Mode B"). Emits the same events as the observer session, minus
// chat, so the rest of the bot does not care which mode is running.
//
// Unverified until S4/S6: whether this credential can read `players`, and
// whether `online` and names are filled for non-owners.

const { EventEmitter } = require('node:events')

function createRestPoller ({ rest, intervalSeconds = 30, timers = { setTimeout, clearTimeout } }) {
  const emitter = new EventEmitter()
  let timer = null
  let stopped = true
  let failures = 0
  let first = true

  async function tick () {
    let realm
    try {
      realm = await rest.getRealm()
    } catch (err) {
      failures++
      if (failures === 1 || failures % 10 === 0) emitter.emit('down', { reason: err.message, failures })
      if (!first) first = true // next success is a fresh baseline
      return schedule(Math.min(intervalSeconds * 1000 * 2 ** Math.min(failures, 4), 5 * 60 * 1000))
    }
    failures = 0
    if (!Array.isArray(realm.players)) {
      emitter.emit('down', { reason: 'Realm response has no player list for this credential' })
      return schedule(intervalSeconds * 1000 * 4)
    }
    const online = realm.players.filter(p => p.online && p.xuid).map(p => ({ xuid: p.xuid, gamertag: p.name, platform: null }))
    emitter.emit('poll', { online, realm, baseline: first })
    if (first) first = false
    schedule(intervalSeconds * 1000)
  }

  function schedule (ms) {
    if (stopped) return
    timer = timers.setTimeout(() => { tick().catch(err => emitter.emit('down', { reason: err.message })) }, ms)
    timer?.unref?.()
  }

  emitter.start = () => { stopped = false; first = true; schedule(0) }
  emitter.stop = () => { stopped = true; if (timer) timers.clearTimeout(timer) }
  emitter.say = () => {} // no chat in Mode B
  emitter.tick = tick
  return emitter
}

module.exports = { createRestPoller }

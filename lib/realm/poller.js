'use strict'

// Mode B: no game client. Poll the Realm's player list over REST and diff it
// (spec 3, "Mode B"). Emits 'poll' and 'down'; the bridge turns polls into the
// same joins and leaves the observer session produces.
//
// S6 (docs/spike-findings.md): the observer as a plain member can read
// `players` and `online`, but every `name` is null. Names come from
// `gamertags.resolve` (lib/realm/gamertags.js) when one is given.

const { EventEmitter } = require('node:events')

function createRestPoller ({ rest, gamertags = null, intervalSeconds = 30, timers = { setTimeout, clearTimeout } }) {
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
    const unnamed = online.filter(p => !p.gamertag)
    if (gamertags && unnamed.length) {
      let names = new Map()
      try { names = await gamertags.resolve(unnamed.map(p => p.xuid)) } catch { /* announce without a name */ }
      for (const p of unnamed) p.gamertag = names.get(p.xuid) || ''
    }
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
  emitter.tick = tick
  return emitter
}

module.exports = { createRestPoller }

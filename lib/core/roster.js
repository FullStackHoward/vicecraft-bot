'use strict'

// Who is on the Realm right now (spec 5.1). Pure state, no I/O.
//
// Two ways in:
//   Mode A: player-list "add" records carry xuid + username; "remove"
//           records carry only the uuid, so uuid -> xuid is remembered.
//   Mode B: each REST poll replaces the whole list (`replaceAll`).
//
// Baseline: between `beginBaseline()` and `endBaseline()` (connect to spawn
// in Mode A, the first poll in Mode B) records seed the roster silently.
// After every reconnect the list is rebuilt the same way, so a restart never
// re-announces people who were already online.

function createRoster ({ now = Date.now, rejoinQuietSeconds = 120, selfXuid = null } = {}) {
  const online = new Map() // xuid -> { xuid, gamertag, platform, joinedAt }
  const uuidToXuid = new Map()
  const lastLeft = new Map() // xuid -> ms
  let baseline = null // Map collected during a baseline, or null

  function isSelf (xuid) {
    return selfXuid != null && String(xuid) === String(selfXuid)
  }

  function setSelf (xuid) { selfXuid = xuid == null ? null : String(xuid) }

  function beginBaseline () {
    baseline = new Map()
    uuidToXuid.clear()
  }

  // Ends the baseline. Players present before and still present keep their
  // join time; anyone missing is dropped silently. Returns the list of xuids
  // that are online now, for enforcement to evaluate quietly.
  function endBaseline () {
    if (!baseline) return []
    const at = now()
    const next = new Map()
    for (const [xuid, p] of baseline) {
      const prev = online.get(xuid)
      next.set(xuid, { ...p, joinedAt: prev ? prev.joinedAt : at })
    }
    for (const xuid of online.keys()) if (!next.has(xuid)) lastLeft.set(xuid, at)
    online.clear()
    for (const [k, v] of next) online.set(k, v)
    baseline = null
    return [...online.values()]
  }

  function inBaseline () { return baseline !== null }

  // Returns { type: 'join', player, quiet } or null when nothing changed.
  // `quiet` is true for a rejoin inside REJOIN_QUIET_SECONDS.
  function add ({ xuid, gamertag, platform = null, uuid = null }) {
    if (xuid == null || xuid === '' || isSelf(xuid)) return null
    xuid = String(xuid)
    if (uuid != null) uuidToXuid.set(String(uuid), xuid)
    const player = { xuid, gamertag: gamertag || '', platform }
    if (baseline) {
      baseline.set(xuid, player)
      return null
    }
    if (online.has(xuid)) {
      // Name or platform refresh; not a new join.
      Object.assign(online.get(xuid), { gamertag: player.gamertag || online.get(xuid).gamertag, platform: platform ?? online.get(xuid).platform })
      return null
    }
    const at = now()
    const left = lastLeft.get(xuid)
    const quiet = left != null && at - left < rejoinQuietSeconds * 1000
    const entry = { ...player, joinedAt: at }
    online.set(xuid, entry)
    return { type: 'join', player: { ...entry }, quiet }
  }

  // Accepts { uuid } (Mode A) or { xuid }. Returns { type: 'leave', player } or null.
  function remove ({ uuid = null, xuid = null }) {
    if (xuid == null && uuid != null) xuid = uuidToXuid.get(String(uuid))
    if (xuid == null) return null
    xuid = String(xuid)
    if (uuid != null) uuidToXuid.delete(String(uuid))
    if (baseline) { baseline.delete(xuid); return null }
    const p = online.get(xuid)
    if (!p) return null
    online.delete(xuid)
    lastLeft.set(xuid, now())
    return { type: 'leave', player: { ...p } }
  }

  // Mode B: replace with a full list. Returns join and leave events.
  function replaceAll (players) {
    const events = []
    const seen = new Set()
    for (const p of players) {
      if (p.xuid == null || isSelf(p.xuid)) continue
      seen.add(String(p.xuid))
      const ev = add(p)
      if (ev) events.push(ev)
    }
    for (const xuid of [...online.keys()]) {
      if (!seen.has(xuid)) {
        const ev = remove({ xuid })
        if (ev) events.push(ev)
      }
    }
    return events
  }

  // Everyone is gone (Realm closed or observer lost the connection). Nothing
  // is announced; sessions are closed by the caller.
  function clear () {
    const at = now()
    for (const xuid of online.keys()) lastLeft.set(xuid, at)
    online.clear()
    uuidToXuid.clear()
    baseline = null
  }

  function get (xuid) {
    const p = online.get(String(xuid))
    return p ? { ...p } : null
  }

  function findByName (name) {
    if (!name) return null
    const lower = String(name).toLowerCase()
    for (const p of online.values()) if (p.gamertag.toLowerCase() === lower) return { ...p }
    return null
  }

  function list () {
    return [...online.values()].map(p => ({ ...p })).sort((a, b) => a.joinedAt - b.joinedAt)
  }

  return { beginBaseline, endBaseline, inBaseline, add, remove, replaceAll, clear, get, findByName, list, isSelf, setSelf, get size () { return online.size } }
}

module.exports = { createRoster }

'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { openDb } = require('../lib/core/db')
const { createRoster } = require('../lib/core/roster')
const { createActivity, formatDuration } = require('../lib/core/activity')
const { makeClock } = require('./helpers')

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

function setup () {
  const clock = makeClock(100 * DAY)
  const db = openDb(':memory:', { now: clock.now })
  const roster = createRoster({ now: clock.now })
  const activity = createActivity({ db, roster, now: clock.now })
  return { clock, db, roster, activity }
}

// Writes a finished (or open, when left is null) session straight into the db.
function session (c, xuid, joined, left = null) {
  c.db.raw.prepare('INSERT INTO sessions (xuid, joined_at, left_at) VALUES (?, ?, ?)').run(xuid, joined, left)
}
function seen (c, xuid, gamertag, at) {
  c.db.q.upsertSeen.run({ xuid, gamertag, platform: '1', at })
}

test('playtime sums closed sessions', () => {
  const c = setup()
  const t = c.clock.t
  session(c, '1', t - 5 * HOUR, t - 4 * HOUR)
  session(c, '1', t - 3 * HOUR, t - 3 * HOUR + 30 * MIN)
  session(c, '2', t - 5 * HOUR, t - 1 * HOUR)
  assert.equal(c.activity.playtime('1'), 90 * MIN)
  assert.equal(c.activity.playtime(1), 90 * MIN)
})

test('playtime counts an open session up to now', () => {
  const c = setup()
  session(c, '1', c.clock.t - 2 * HOUR)
  assert.equal(c.activity.playtime('1'), 2 * HOUR)
  c.clock.t += 30 * MIN
  assert.equal(c.activity.playtime('1'), 2 * HOUR + 30 * MIN)
})

test('playtime { days } clips a straddling session and excludes older ones', () => {
  const c = setup()
  const t = c.clock.t
  session(c, '1', t - 10 * DAY, t - 9 * DAY) // entirely outside the window
  session(c, '1', t - 7 * DAY - 2 * HOUR, t - 7 * DAY + 3 * HOUR) // only the last 3h inside
  session(c, '1', t - 1 * DAY, t - 1 * DAY + HOUR) // fully inside
  assert.equal(c.activity.playtime('1', { days: 7 }), 4 * HOUR)
  assert.equal(c.activity.playtime('1'), DAY + 5 * HOUR + HOUR)
})

test('playtime for an unknown xuid is 0', () => {
  const c = setup()
  assert.equal(c.activity.playtime('999'), 0)
  assert.equal(c.activity.playtime('999', { days: 7 }), 0)
})

test('lastSeen: an online player reports online with their join time', () => {
  const c = setup()
  c.roster.add({ xuid: '1', gamertag: 'Alpha' })
  const joinedAt = c.clock.t
  c.clock.t += 5 * MIN
  assert.deepEqual(c.activity.lastSeen('1'), { online: true, since: joinedAt })
})

test('lastSeen: an offline player reports their latest left_at', () => {
  const c = setup()
  const t = c.clock.t
  seen(c, '1', 'Alpha', t - 9 * HOUR)
  session(c, '1', t - 10 * HOUR, t - 8 * HOUR)
  session(c, '1', t - 6 * HOUR, t - 5 * HOUR)
  session(c, '1', t - 9 * HOUR, t - 7 * HOUR)
  assert.deepEqual(c.activity.lastSeen('1'), { online: false, at: t - 5 * HOUR })
})

test('lastSeen: seen but no closed session falls back to roster_seen.last_seen', () => {
  const c = setup()
  seen(c, '1', 'Alpha', 12345)
  assert.deepEqual(c.activity.lastSeen('1'), { online: false, at: 12345 })
  session(c, '1', 1000) // an open session has no left_at
  assert.deepEqual(c.activity.lastSeen('1'), { online: false, at: 12345 })
})

test('lastSeen: a never-seen player has at null', () => {
  const c = setup()
  assert.deepEqual(c.activity.lastSeen('404'), { online: false, at: null })
})

test('findPlayer matches a gamertag case-insensitively', () => {
  const c = setup()
  seen(c, '2535400000001', 'CoolPlayer', 1)
  assert.equal(c.activity.findPlayer('coolplayer').xuid, '2535400000001')
  assert.equal(c.activity.findPlayer('  COOLPLAYER ').xuid, '2535400000001')
})

test('findPlayer resolves an XUID string via getSeen', () => {
  const c = setup()
  seen(c, '2535400000001', 'CoolPlayer', 1)
  assert.equal(c.activity.findPlayer('2535400000001').gamertag, 'CoolPlayer')
})

test('findPlayer: unknown and empty values give null', () => {
  const c = setup()
  seen(c, '2535400000001', 'CoolPlayer', 1)
  assert.equal(c.activity.findPlayer('Nobody'), null)
  assert.equal(c.activity.findPlayer('9999999999'), null)
  assert.equal(c.activity.findPlayer(''), null)
  assert.equal(c.activity.findPlayer('   '), null)
  assert.equal(c.activity.findPlayer(null), null)
  assert.equal(c.activity.findPlayer(undefined), null)
})

test('recoverAfterCrash closes open sessions at last_alive, never before they started', () => {
  const c = setup()
  const t = c.clock.t
  const lastAlive = t - 2 * HOUR
  c.db.setState('last_alive', lastAlive)
  session(c, '1', t - 5 * HOUR) // started before the crash point
  session(c, '2', t - HOUR) // started after last_alive: must not go negative
  session(c, '3', t - 6 * HOUR, t - 4 * HOUR) // already closed, untouched
  c.activity.recoverAfterCrash()
  const left = xuid => c.db.raw.prepare('SELECT left_at, joined_at FROM sessions WHERE xuid = ?').get(xuid)
  assert.equal(left('1').left_at, lastAlive)
  assert.equal(left('2').left_at, left('2').joined_at)
  assert.equal(left('3').left_at, t - 4 * HOUR)
  assert.equal(c.activity.playtime('2'), 0)
})

test('recoverAfterCrash with no last_alive closes at now', () => {
  const c = setup()
  session(c, '1', c.clock.t - HOUR)
  c.activity.recoverAfterCrash()
  assert.equal(c.db.raw.prepare('SELECT left_at FROM sessions WHERE xuid = ?').get('1').left_at, c.clock.t)
})

test('heartbeat writes last_alive = now', () => {
  const c = setup()
  assert.equal(c.db.getState('last_alive'), null)
  c.activity.heartbeat()
  assert.equal(c.db.getState('last_alive'), String(c.clock.t))
  c.clock.t += MIN
  c.activity.heartbeat()
  assert.equal(c.db.getState('last_alive'), String(c.clock.t))
})

test('formatDuration', () => {
  assert.equal(formatDuration(0), 'under a minute')
  assert.equal(formatDuration(59_999), 'under a minute')
  assert.equal(formatDuration(45 * MIN), '45m')
  assert.equal(formatDuration(3 * HOUR + 20 * MIN), '3h 20m')
  assert.equal(formatDuration(DAY + 2 * HOUR), '1d 2h')
  assert.equal(formatDuration(HOUR), '1h')
  assert.equal(formatDuration(2 * DAY), '2d')
})

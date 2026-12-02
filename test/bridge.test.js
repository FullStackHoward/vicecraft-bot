'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { openDb } = require('../lib/core/db')
const { createRoster } = require('../lib/core/roster')
const { createBridge } = require('../lib/core/bridge')
const { makeCfg, makeClock, makeTimers, makeStaff, flush } = require('./helpers')

function setup (env = {}, onChange) {
  const clock = makeClock()
  const timers = makeTimers(clock)
  const db = openDb(':memory:', { now: clock.now })
  const cfg = makeCfg(env)
  const staff = makeStaff()
  const roster = createRoster({ now: clock.now, rejoinQuietSeconds: cfg.rejoinQuietSeconds })
  const calls = { join: [], leave: [], reset: 0 }
  const announcer = {
    join: (p, o) => calls.join.push({ xuid: p.xuid, quiet: !!o?.quiet }),
    leave: p => calls.leave.push(p.xuid),
    reset: () => { calls.reset++ },
  }
  const source = new EventEmitter()
  const bridge = createBridge({ db, roster, announcer, staff, source, onChange, now: clock.now, timers })
  return { clock, timers, db, staff, source, roster, calls, bridge }
}
const P = (xuid, gamertag) => ({ xuid, gamertag, platform: 1 })

test('13k Mode B: a baseline poll posts nothing, a second poll with one new player announces once', async () => {
  const c = setup()
  c.source.emit('poll', { online: [P('1', 'Alpha'), P('2', 'Bravo')], realm: {}, baseline: true })
  assert.equal(c.calls.join.length, 0)
  assert.equal(c.bridge.connected(), true)

  c.source.emit('poll', { online: [P('1', 'Alpha'), P('2', 'Bravo'), P('3', 'Charlie')], realm: {} })
  assert.deepEqual(c.calls.join, [{ xuid: '3', quiet: false }])
  assert.equal(c.db.q.getSeen.get('3').gamertag, 'Charlie')

  // An unchanged poll announces nothing more.
  c.source.emit('poll', { online: [P('1', 'Alpha'), P('2', 'Bravo'), P('3', 'Charlie')], realm: {} })
  assert.equal(c.calls.join.length, 1)
  await flush()
})

test('13k Mode B: the very first poll is a baseline even without the baseline flag', async () => {
  const c = setup()
  c.source.emit('poll', { online: [P('1', 'Alpha')], realm: {} })
  assert.equal(c.calls.join.length, 0)
})

test('13k Mode B: a player who disappears produces a leave and closes the session', async () => {
  const c = setup()
  c.source.emit('poll', { online: [P('1', 'Alpha'), P('2', 'Bravo')], realm: {}, baseline: true })
  c.source.emit('poll', { online: [P('1', 'Alpha')], realm: {} })
  assert.deepEqual(c.calls.leave, ['2'])
  const open = c.db.raw.prepare('SELECT COUNT(*) AS n FROM sessions WHERE left_at IS NULL').get().n
  assert.equal(open, 1)
})

test('13k Mode B: a quick rejoin is passed to the announcer as quiet', async () => {
  const c = setup()
  c.source.emit('poll', { online: [P('1', 'Alpha')], realm: {}, baseline: true })
  c.source.emit('poll', { online: [], realm: {} })
  c.clock.t += 30_000
  c.source.emit('poll', { online: [P('1', 'Alpha')], realm: {} })
  assert.deepEqual(c.calls.join, [{ xuid: '1', quiet: true }])
})

test('13k Mode A: baseline + add records + ready announce nobody; an add after ready announces', async () => {
  const c = setup()
  c.source.emit('baseline')
  c.source.emit('self', { xuid: '99' })
  c.source.emit('add', { xuid: '1', gamertag: 'Alpha', platform: 1, uuid: 'u1' })
  c.source.emit('add', { xuid: '2', gamertag: 'Bravo', platform: 1, uuid: 'u2' })
  c.source.emit('add', { xuid: '99', gamertag: 'Bot', platform: 1, uuid: 'u99' })
  assert.equal(c.calls.join.length, 0)
  c.source.emit('ready')
  assert.equal(c.calls.join.length, 0)
  assert.equal(c.bridge.connected(), true)

  c.source.emit('add', { xuid: '3', gamertag: 'Charlie', platform: 1, uuid: 'u3' })
  assert.deepEqual(c.calls.join, [{ xuid: '3', quiet: false }])

  c.source.emit('remove', { uuid: 'u3' })
  assert.deepEqual(c.calls.leave, ['3'])
})

test('13k Mode A: after down and a reconnect, the second baseline announces nobody', async () => {
  const c = setup()
  c.source.emit('baseline'); c.source.emit('add', { xuid: '1', gamertag: 'Alpha', uuid: 'u1' }); c.source.emit('ready')
  c.source.emit('down', { reason: 'lost' })
  assert.equal(c.bridge.connected(), false)
  assert.equal(c.calls.reset, 1)
  c.source.emit('baseline')
  c.source.emit('add', { xuid: '1', gamertag: 'Alpha', uuid: 'u1b' })
  c.source.emit('add', { xuid: '2', gamertag: 'Bravo', uuid: 'u2' })
  c.source.emit('ready')
  assert.equal(c.calls.join.length, 0)
  assert.equal(c.bridge.connected(), true)
})

test('Mode A: losing the Realm for more than 5 minutes alerts staff once', async () => {
  const c = setup()
  c.source.emit('baseline'); c.source.emit('ready')
  c.source.emit('down', { reason: 'kicked' })
  await c.timers.advance(4 * 60_000)
  assert.equal(c.staff.alerts.length, 0)
  await c.timers.advance(70_000)
  assert.equal(c.staff.alerts.length, 1)
})

test('Mode A: the baseline records players already online (seen + open sessions) without announcing them', () => {
  const c = setup()
  c.source.emit('baseline')
  c.source.emit('self', { xuid: '99' })
  c.source.emit('add', { xuid: '1', gamertag: 'Alpha', platform: 1, uuid: 'u1' })
  c.source.emit('add', { xuid: '2', gamertag: 'Bravo', platform: 1, uuid: 'u2' })
  c.source.emit('add', { xuid: '99', gamertag: 'Bot', platform: 1, uuid: 'u99' })
  c.source.emit('ready')
  assert.equal(c.calls.join.length, 0)
  assert.equal(c.db.q.getSeen.get('1').gamertag, 'Alpha')
  assert.equal(c.db.q.getSeen.get('2').gamertag, 'Bravo')
  const open = c.db.raw.prepare('SELECT xuid FROM sessions WHERE left_at IS NULL ORDER BY xuid').all().map(r => r.xuid)
  assert.deepEqual(open, ['1', '2'])
})

test('onChange runs after a join and after a leave (Mode B)', () => {
  let n = 0
  const c = setup({}, () => { n++ })
  c.source.emit('poll', { online: [P('1', 'Alpha')], realm: {}, baseline: true })
  const afterBaseline = n
  c.source.emit('poll', { online: [P('1', 'Alpha'), P('2', 'Bravo')], realm: {} })
  assert.equal(n, afterBaseline + 1)
  c.source.emit('poll', { online: [P('1', 'Alpha')], realm: {} })
  assert.equal(n, afterBaseline + 2)
})

test('onChange runs after a join and after a leave (Mode A)', () => {
  let n = 0
  const c = setup({}, () => { n++ })
  c.source.emit('baseline'); c.source.emit('ready')
  const base = n
  c.source.emit('add', { xuid: '3', gamertag: 'Charlie', uuid: 'u3' })
  assert.equal(n, base + 1)
  c.source.emit('remove', { uuid: 'u3' })
  assert.equal(n, base + 2)
})

test('onChange runs after a baseline finishes, with the roster already filled', () => {
  const seenSizes = []
  let c
  c = setup({}, () => { seenSizes.push(c.roster.size) })
  c.source.emit('baseline')
  c.source.emit('add', { xuid: '1', gamertag: 'Alpha', uuid: 'u1' })
  assert.equal(seenSizes.length, 0)
  c.source.emit('ready')
  assert.deepEqual(seenSizes, [1])
})

test('onChange runs after the Realm goes down, with the roster already cleared', () => {
  const sizes = []
  let c
  c = setup({}, () => { sizes.push([c.roster.size, c.bridge.connected()]) })
  c.source.emit('baseline'); c.source.emit('add', { xuid: '1', gamertag: 'Alpha', uuid: 'u1' }); c.source.emit('ready')
  sizes.length = 0
  c.source.emit('down', { reason: 'lost' })
  assert.deepEqual(sizes, [[0, false]])
})

test('a throwing onChange alerts staff instead of breaking the bridge', () => {
  const c = setup({}, () => { throw new Error('listener exploded') })
  c.source.emit('baseline'); c.source.emit('ready')
  assert.equal(c.bridge.connected(), true)
  assert.ok(c.staff.alerts.some(a => /listener exploded/.test(a)))
  c.source.emit('add', { xuid: '3', gamertag: 'Charlie', uuid: 'u3' })
  assert.deepEqual(c.calls.join, [{ xuid: '3', quiet: false }])
  assert.equal(c.db.q.getSeen.get('3').gamertag, 'Charlie')
  c.source.emit('down', { reason: 'x' })
  assert.equal(c.bridge.connected(), false)
  assert.equal(c.calls.reset, 1)
})

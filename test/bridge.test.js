'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { openDb } = require('../lib/core/db')
const { createRoster } = require('../lib/core/roster')
const { createLinks } = require('../lib/core/links')
const { createEnforcer } = require('../lib/core/enforcer')
const { createBridge } = require('../lib/core/bridge')
const { makeCfg, makeClock, makeTimers, makeRest, makeMembership, makeStaff, flush } = require('./helpers')

function setup (env = {}) {
  const clock = makeClock()
  const timers = makeTimers(clock)
  const db = openDb(':memory:', { now: clock.now })
  const cfg = makeCfg({ ENFORCEMENT_MODE: 'off', ...env })
  const staff = makeStaff()
  const rest = makeRest()
  const links = createLinks({ db, now: clock.now })
  const real = createEnforcer({ db, cfg, rest, links, membership: makeMembership(), staff, now: clock.now, timers })
  const evaluated = []
  const enforcer = { ...real, evaluate: (p, o) => { evaluated.push(p.xuid); return real.evaluate(p, o) } }
  const roster = createRoster({ now: clock.now, rejoinQuietSeconds: cfg.rejoinQuietSeconds })
  const calls = { join: [], leave: [], linked: [], reset: 0 }
  const announcer = {
    join: (p, o) => calls.join.push({ xuid: p.xuid, quiet: !!o?.quiet }),
    leave: p => calls.leave.push(p.xuid),
    linked: x => calls.linked.push(x),
    reset: () => { calls.reset++ },
  }
  const source = new EventEmitter()
  source.said = []
  source.say = t => source.said.push(t)
  const bridge = createBridge({ db, cfg, roster, announcer, enforcer, links, staff, source, now: clock.now, timers })
  return { clock, timers, db, links, staff, source, roster, calls, evaluated, bridge, real }
}
const P = (xuid, gamertag) => ({ xuid, gamertag, platform: 1 })

test('13k Mode B: a baseline poll posts nothing, a second poll with one new player announces once', async () => {
  const c = setup()
  c.source.emit('poll', { online: [P('1', 'Alpha'), P('2', 'Bravo')], realm: {}, baseline: true })
  assert.equal(c.calls.join.length, 0)
  assert.equal(c.bridge.connected(), true)
  assert.deepEqual(c.evaluated.sort(), ['1', '2']) // present players are evaluated quietly
  c.evaluated.length = 0

  c.source.emit('poll', { online: [P('1', 'Alpha'), P('2', 'Bravo'), P('3', 'Charlie')], realm: {} })
  assert.deepEqual(c.calls.join, [{ xuid: '3', quiet: false }])
  assert.deepEqual(c.evaluated, ['3'])
  assert.equal(c.db.q.getSeen.get('3').gamertag, 'Charlie')

  // An unchanged poll announces nothing more.
  c.source.emit('poll', { online: [P('1', 'Alpha'), P('2', 'Bravo'), P('3', 'Charlie')], realm: {} })
  assert.equal(c.calls.join.length, 1)
  assert.deepEqual(c.evaluated, ['3'])
  await flush(); c.real.stop()
})

test('13k Mode B: the very first poll is a baseline even without the baseline flag', async () => {
  const c = setup()
  c.source.emit('poll', { online: [P('1', 'Alpha')], realm: {} })
  assert.equal(c.calls.join.length, 0)
  c.real.stop()
})

test('13k Mode B: a player who disappears produces a leave, and the owner is set from the realm', async () => {
  const c = setup()
  c.source.emit('poll', { online: [P('1', 'Alpha'), P('2', 'Bravo')], realm: { ownerXuid: '50' }, baseline: true })
  assert.equal(c.real.neverAct('50'), true)
  c.source.emit('poll', { online: [P('1', 'Alpha')], realm: {} })
  assert.deepEqual(c.calls.leave, ['2'])
  const open = c.db.raw.prepare('SELECT COUNT(*) AS n FROM sessions WHERE left_at IS NULL').get().n
  assert.equal(open, 1)
  c.real.stop()
})

test('13k Mode B: a quick rejoin is passed to the announcer as quiet', async () => {
  const c = setup()
  c.source.emit('poll', { online: [P('1', 'Alpha')], realm: {}, baseline: true })
  c.source.emit('poll', { online: [], realm: {} })
  c.clock.t += 30_000
  c.source.emit('poll', { online: [P('1', 'Alpha')], realm: {} })
  assert.deepEqual(c.calls.join, [{ xuid: '1', quiet: true }])
  c.real.stop()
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
  assert.deepEqual(c.evaluated.sort(), ['1', '2'])
  c.evaluated.length = 0

  c.source.emit('add', { xuid: '3', gamertag: 'Charlie', platform: 1, uuid: 'u3' })
  assert.deepEqual(c.calls.join, [{ xuid: '3', quiet: false }])
  assert.deepEqual(c.evaluated, ['3'])

  c.source.emit('remove', { uuid: 'u3' })
  assert.deepEqual(c.calls.leave, ['3'])
  c.real.stop()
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
  c.real.stop()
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

test('13k Mode A: a chat event with a valid code links the player and calls source.say', async () => {
  const c = setup()
  c.source.emit('baseline')
  c.source.emit('add', { xuid: '1', gamertag: 'Alice', platform: 1, uuid: 'u1' })
  c.source.emit('ready')
  const s = c.links.startLink('d1', 'Alice')
  // Packet xuid is empty; the bridge resolves it through the roster.
  c.source.emit('chat', { message: s.display, senderName: 'Alice', senderXuid: '' })
  await flush()
  assert.equal(c.links.getByXuid('1').discord_id, 'd1')
  assert.equal(c.source.said.length, 1)
  assert.match(c.source.said[0], /Alice is now linked/)
  assert.deepEqual(c.calls.linked, ['1'])
  assert.ok(c.staff.logs.some(l => l.includes('linked')))
  assert.equal(c.db.raw.prepare("SELECT COUNT(*) AS n FROM actions WHERE kind = 'link'").get().n, 1)
  c.real.stop()
})

test('chat: a wrong sender links nobody; an expired code gets a hint; ordinary chat is ignored', async () => {
  const c = setup()
  c.source.emit('baseline'); c.source.emit('ready')
  const s = c.links.startLink('d1', 'Alice')
  c.source.emit('chat', { message: s.display, senderName: 'Mallory', senderXuid: '66' })
  c.source.emit('chat', { message: 'hello world', senderName: 'Mallory', senderXuid: '66' })
  await flush()
  assert.equal(c.links.getByXuid('66'), null)
  assert.equal(c.source.said.length, 0)
  c.clock.t += 11 * 60_000
  c.source.emit('chat', { message: s.display, senderName: 'Alice', senderXuid: '1' })
  await flush()
  assert.equal(c.source.said.length, 1)
  assert.match(c.source.said[0], /expired/)
  assert.equal(c.links.getByXuid('1'), null)
})

test('isKnown reflects links and never-act players', () => {
  const c = setup()
  assert.equal(c.bridge.isKnown('1'), false)
  c.links.assign('d1', '1', 'A', null)
  assert.equal(c.bridge.isKnown('1'), true)
  c.real.setOwner('7')
  assert.equal(c.bridge.isKnown('7'), true)
})

'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createRoster } = require('../lib/core/roster')
const { makeClock } = require('./helpers')

const rec = (xuid, gamertag, uuid) => ({ xuid, gamertag, platform: 1, uuid: uuid ?? `uuid-${xuid}` })

test('check 6: baseline after connect announces nobody', () => {
  const clock = makeClock()
  const roster = createRoster({ now: clock.now, rejoinQuietSeconds: 120 })
  roster.beginBaseline()
  assert.equal(roster.add(rec('1', 'Alpha')), null)
  assert.equal(roster.add(rec('2', 'Bravo')), null)
  assert.ok(roster.inBaseline())
  const present = roster.endBaseline()
  assert.deepEqual(present.map(p => p.gamertag).sort(), ['Alpha', 'Bravo'])
  assert.equal(roster.size, 2)
  assert.ok(!roster.inBaseline())
  // After the baseline a genuinely new player is a join.
  const ev = roster.add(rec('3', 'Charlie'))
  assert.equal(ev.type, 'join')
  assert.equal(ev.quiet, false)
})

test('check 6: baseline after reconnect announces nobody and drops missing players silently', () => {
  const clock = makeClock()
  const roster = createRoster({ now: clock.now })
  roster.beginBaseline()
  roster.add(rec('1', 'Alpha')); roster.add(rec('2', 'Bravo'))
  roster.endBaseline()

  roster.clear() // connection lost
  assert.equal(roster.size, 0)
  clock.t += 5000
  roster.beginBaseline()
  assert.equal(roster.add(rec('1', 'Alpha')), null)
  assert.equal(roster.add(rec('3', 'Charlie')), null)
  roster.endBaseline()
  assert.deepEqual(roster.list().map(p => p.xuid).sort(), ['1', '3'])
})

test('check 6: a baseline rebuild keeps join times of players who stayed', () => {
  const clock = makeClock()
  const roster = createRoster({ now: clock.now })
  roster.beginBaseline(); roster.add(rec('1', 'Alpha')); roster.endBaseline()
  const joinedAt = roster.get('1').joinedAt
  clock.t += 60_000
  roster.beginBaseline(); roster.add(rec('1', 'Alpha')); roster.endBaseline()
  assert.equal(roster.get('1').joinedAt, joinedAt)
})

test('check 6: the observer itself and empty xuids are ignored', () => {
  const roster = createRoster({ now: makeClock().now, selfXuid: '99' })
  assert.equal(roster.add(rec('99', 'Bot')), null)
  assert.equal(roster.add({ xuid: '', gamertag: 'Ghost' }), null)
  assert.equal(roster.add({ gamertag: 'Ghost' }), null)
  assert.equal(roster.size, 0)
  roster.setSelf('5')
  assert.equal(roster.add(rec('5', 'Bot2')), null)
})

test('check 6: Mode A remove records carry only a uuid and resolve to the xuid', () => {
  const roster = createRoster({ now: makeClock().now })
  const join = roster.add(rec('1', 'Alpha', 'aaaa-uuid'))
  assert.equal(join.type, 'join')
  assert.equal(roster.remove({ uuid: 'unknown-uuid' }), null)
  const leave = roster.remove({ uuid: 'aaaa-uuid' })
  assert.equal(leave.type, 'leave')
  assert.equal(leave.player.xuid, '1')
  assert.equal(leave.player.gamertag, 'Alpha')
  assert.equal(roster.size, 0)
  assert.equal(roster.remove({ uuid: 'aaaa-uuid' }), null) // already gone
})

test('check 6: a duplicate add for an online player is not a new join', () => {
  const roster = createRoster({ now: makeClock().now })
  assert.equal(roster.add(rec('1', 'Alpha')).type, 'join')
  assert.equal(roster.add(rec('1', 'Alpha')), null)
})

test('check 6: replaceAll returns the join and leave diff (Mode B)', () => {
  const roster = createRoster({ now: makeClock().now, selfXuid: '99' })
  let evs = roster.replaceAll([{ xuid: '1', gamertag: 'Alpha' }, { xuid: '2', gamertag: 'Bravo' }, { xuid: '99', gamertag: 'Bot' }])
  assert.deepEqual(evs.map(e => [e.type, e.player.xuid]), [['join', '1'], ['join', '2']])
  evs = roster.replaceAll([{ xuid: '2', gamertag: 'Bravo' }, { xuid: '3', gamertag: 'Charlie' }])
  assert.deepEqual(evs.map(e => [e.type, e.player.xuid]), [['join', '3'], ['leave', '1']])
  assert.equal(roster.replaceAll([{ xuid: '2', gamertag: 'Bravo' }, { xuid: '3', gamertag: 'Charlie' }]).length, 0)
})

test('check 6: replaceAll during a baseline is silent', () => {
  const roster = createRoster({ now: makeClock().now })
  roster.beginBaseline()
  assert.deepEqual(roster.replaceAll([{ xuid: '1', gamertag: 'Alpha' }]), [])
  assert.equal(roster.endBaseline().length, 1)
})

test('check 7: a rejoin inside the quiet period is flagged quiet', () => {
  const clock = makeClock()
  const roster = createRoster({ now: clock.now, rejoinQuietSeconds: 120 })
  assert.equal(roster.add(rec('1', 'Alpha')).quiet, false)
  roster.remove({ xuid: '1' })
  clock.t += 119_000
  assert.equal(roster.add(rec('1', 'Alpha')).quiet, true)
})

test('check 7: a rejoin after the quiet period is announced normally', () => {
  const clock = makeClock()
  const roster = createRoster({ now: clock.now, rejoinQuietSeconds: 120 })
  roster.add(rec('1', 'Alpha'))
  roster.remove({ xuid: '1' })
  clock.t += 121_000
  assert.equal(roster.add(rec('1', 'Alpha')).quiet, false)
})

test('check 7: quiet period also applies to Mode B replaceAll rejoins', () => {
  const clock = makeClock()
  const roster = createRoster({ now: clock.now, rejoinQuietSeconds: 120 })
  roster.replaceAll([{ xuid: '1', gamertag: 'Alpha' }])
  clock.t += 30_000
  roster.replaceAll([])
  clock.t += 30_000
  const evs = roster.replaceAll([{ xuid: '1', gamertag: 'Alpha' }])
  assert.equal(evs[0].quiet, true)
})

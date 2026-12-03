'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { openDb } = require('../lib/core/db')
const { createRoster } = require('../lib/core/roster')
const { createPlayerList, render } = require('../lib/discord/playerlist')
const { makeClock, makeTimers, makeStaff, flush, HOSTILE, assertNoMentions } = require('./helpers')

const KEY = 'playerlist_message_id'
const unknownMessage = () => Object.assign(new Error('Unknown Message'), { code: 10008 })
const quiet = { log () {}, warn () {}, error () {} }

function makeChannel () {
  const ch = {
    id: '444444444444444444',
    sent: [],
    edits: [],
    pinned: [],
    editError: null,
    sendError: null,
    messages: {
      async edit (id, payload) {
        if (ch.editError) throw ch.editError
        ch.edits.push({ id, payload })
        return fakeMessage(ch, id)
      },
      async fetch () { return new Map() },
    },
    async send (payload) {
      if (ch.sendError) throw ch.sendError
      ch.sent.push(payload)
      return fakeMessage(ch, `msg${ch.sent.length}`)
    },
  }
  return ch
}

function fakeMessage (ch, id) {
  return { id, pinned: ch.pinned.includes(id), async pin () { ch.pinned.push(id) } }
}

// postHour 6 keeps the daily resurface out of these tests: the test clock
// starts at 19:16 Eastern, outside 06:00-09:59.
function setup ({ connected = true, getChannel, postHour = 6 } = {}) {
  const clock = makeClock()
  const timers = makeTimers(clock)
  const db = openDb(':memory:', { now: clock.now })
  const roster = createRoster({ now: clock.now })
  const staff = makeStaff()
  const channel = makeChannel()
  const state = { connected }
  const list = createPlayerList({
    db, roster, staff, now: clock.now, timers, postHour, logger: quiet,
    getChannel: getChannel ?? (async () => channel),
    isConnected: () => state.connected,
  })
  return { clock, timers, db, roster, staff, channel, state, list }
}

const embedOf = payload => payload.embeds[0]

test('start() posts a new message after the debounce and stores its id', async () => {
  const c = setup()
  c.roster.add({ xuid: '1', gamertag: 'Alpha' })
  c.list.start()
  await c.timers.advance(4_000)
  assert.equal(c.channel.sent.length, 0)
  await c.timers.advance(1_500)
  assert.equal(c.channel.sent.length, 1)
  assert.equal(c.channel.edits.length, 0)
  assert.equal(c.db.getState(KEY), 'msg1')
  c.list.stop()
})

test('a later changed() edits the stored message instead of sending', async () => {
  const c = setup()
  c.list.start()
  await c.timers.advance(5_000)
  c.roster.add({ xuid: '1', gamertag: 'Alpha' })
  c.list.changed()
  await c.timers.advance(5_000)
  assert.equal(c.channel.sent.length, 1)
  assert.equal(c.channel.edits.length, 1)
  assert.equal(c.channel.edits[0].id, 'msg1')
  assert.match(embedOf(c.channel.edits[0].payload).description, /Alpha/)
  c.list.stop()
})

test('a restart edits the message id kept in the database', async () => {
  const c = setup()
  c.db.setState(KEY, 'old123')
  c.list.start()
  await c.timers.advance(5_000)
  assert.equal(c.channel.sent.length, 0)
  assert.deepEqual(c.channel.edits.map(e => e.id), ['old123'])
  c.list.stop()
})

test('several changed() calls inside the debounce window produce one edit', async () => {
  const c = setup()
  c.db.setState(KEY, 'm1')
  c.list.changed() // ignored until start()
  c.list.start()
  for (let i = 0; i < 5; i++) { c.list.changed(); await c.timers.advance(500) }
  await c.timers.advance(5_000)
  assert.equal(c.channel.edits.length, 1)
  c.list.stop()
})

test('Unknown Message (10008) posts a fresh message and stores the new id', async () => {
  const c = setup()
  c.db.setState(KEY, 'deleted')
  c.channel.editError = unknownMessage()
  c.list.start()
  await c.timers.advance(5_000)
  assert.equal(c.channel.sent.length, 1)
  assert.equal(c.db.getState(KEY), 'msg1')
  assert.equal(c.staff.alerts.length, 0)
  c.list.stop()
})

test('any other edit error alerts staff and does not send', async () => {
  const c = setup()
  c.db.setState(KEY, 'm1')
  c.channel.editError = Object.assign(new Error('Missing Access'), { code: 50001 })
  c.list.start()
  await c.timers.advance(5_000)
  assert.equal(c.channel.sent.length, 0)
  assert.equal(c.staff.alerts.length, 1)
  assert.match(c.staff.alerts[0], /Missing Access/)
  assert.equal(c.db.getState(KEY), 'm1')
  c.list.stop()
})

test('a failing send alerts staff', async () => {
  const c = setup()
  c.channel.sendError = new Error('boom')
  c.list.start()
  await c.timers.advance(5_000)
  assert.equal(c.staff.alerts.length, 1)
  assert.equal(c.db.getState(KEY), null)
  c.list.stop()
})

test('getChannel rejecting alerts staff and does not throw', async () => {
  const c = setup({ getChannel: async () => { throw new Error('no such channel') } })
  c.list.start()
  await c.timers.advance(5_000)
  assert.equal(c.staff.alerts.length, 1)
  assert.match(c.staff.alerts[0], /no such channel/)
  await assert.doesNotReject(c.list.update())
  c.list.stop()
})

test('stop() prevents further updates', async () => {
  const c = setup()
  c.db.setState(KEY, 'm1')
  c.list.start()
  await c.timers.advance(5_000)
  assert.equal(c.channel.edits.length, 1)
  c.list.stop()
  c.list.changed()
  await c.timers.advance(30 * 60_000)
  assert.equal(c.channel.edits.length, 1)
  assert.equal(c.timers.count(), 0)
})

test('stop() before the debounce fires cancels the pending update', async () => {
  const c = setup()
  c.list.start()
  c.list.stop()
  await c.timers.advance(60_000)
  assert.equal(c.channel.sent.length, 0)
})

test('the self-heal timer re-runs the update every 10 minutes', async () => {
  const c = setup()
  c.db.setState(KEY, 'm1')
  c.list.start()
  await c.timers.advance(5_000)
  assert.equal(c.channel.edits.length, 1)
  await c.timers.advance(10 * 60_000)
  assert.equal(c.channel.edits.length, 2)
  await c.timers.advance(10 * 60_000)
  assert.equal(c.channel.edits.length, 3)
  c.list.stop()
})

test('a change arriving mid-update triggers one more pass', async () => {
  const c = setup()
  c.db.setState(KEY, 'm1')
  let release
  const gate = new Promise(resolve => { release = resolve })
  const origEdit = c.channel.messages.edit
  let first = true
  c.channel.messages.edit = async (id, p) => { if (first) { first = false; await gate } return origEdit(id, p) }
  c.list.start()
  const p = c.list.update()
  await flush()
  c.roster.add({ xuid: '1', gamertag: 'Alpha' })
  const p2 = c.list.update() // arrives while in flight
  release()
  await Promise.all([p, p2])
  assert.equal(c.channel.edits.length, 2)
  assert.match(embedOf(c.channel.edits[1].payload).description, /Alpha/)
  c.list.stop()
})

test('render: connected with nobody online', () => {
  const p = render({ players: [], connected: true, now: 1_000_000 })
  assert.match(embedOf(p).description, /Nobody is on/)
  assert.match(embedOf(p).title, /^0 players/)
})

test('render: lists each name with a relative timestamp; title pluralizes', () => {
  const one = render({ players: [{ xuid: '1', gamertag: 'Alpha', joinedAt: 1_700_000_123_456 }], connected: true, now: 1 })
  assert.equal(embedOf(one).title, '1 player on the Realm')
  assert.match(embedOf(one).description, /Alpha/)
  assert.ok(embedOf(one).description.includes('<t:1700000123:R>'))

  const two = render({
    players: [{ xuid: '1', gamertag: 'Alpha', joinedAt: 1000 }, { xuid: '2', gamertag: 'Bravo', joinedAt: 2000 }],
    connected: true, now: 1,
  })
  assert.equal(embedOf(two).title, '2 players on the Realm')
  assert.match(embedOf(two).description, /Alpha[\s\S]*Bravo/)
  assert.ok(embedOf(two).description.includes('<t:1:R>') && embedOf(two).description.includes('<t:2:R>'))
})

test('render: disconnected says the bot cannot see the Realm', () => {
  const p = render({ players: [{ xuid: '1', gamertag: 'Alpha', joinedAt: 1000 }], connected: false, now: 1 })
  assert.match(embedOf(p).description, /cannot see the Realm/)
  assert.ok(!embedOf(p).description.includes('Alpha'))
})

test('render: more than 40 players shows "…and N more"', () => {
  const players = Array.from({ length: 45 }, (_, i) => ({ xuid: String(i), gamertag: `P${i}`, joinedAt: 1000 }))
  const d = embedOf(render({ players, connected: true, now: 1 })).description
  assert.ok(d.includes('…and 5 more'))
  assert.ok(d.includes('P39') && !d.includes('P40'))
  assert.equal(embedOf(render({ players, connected: true, now: 1 })).title, '45 players on the Realm')
  const exactly = embedOf(render({ players: players.slice(0, 40), connected: true, now: 1 })).description
  assert.ok(!exactly.includes('more'))
})

test('render: hostile gamertags never produce mentions', () => {
  const players = HOSTILE.map((g, i) => ({ xuid: String(i), gamertag: g, joinedAt: 1000 }))
  for (const connected of [true, false]) {
    const p = render({ players, connected, now: 1 })
    assertNoMentions(assert, p.embeds, 'embeds')
    assert.deepEqual(p.allowedMentions.parse, [])
  }
})

test('the posted payload carries empty allowedMentions', async () => {
  const c = setup()
  HOSTILE.forEach((g, i) => c.roster.add({ xuid: String(i + 1), gamertag: g }))
  c.list.start()
  await c.timers.advance(5_000)
  assert.equal(c.channel.sent.length, 1)
  assertNoMentions(assert, c.channel.sent[0].embeds, 'embeds')
  assert.deepEqual(c.channel.sent[0].allowedMentions.parse, [])
  c.list.stop()
})

test('the roster being cleared while disconnected renders the disconnected embed', async () => {
  const c = setup({ connected: false })
  c.list.start()
  await c.timers.advance(5_000)
  assert.match(embedOf(c.channel.sent[0]).description, /cannot see the Realm/)
  c.list.stop()
})

// ---- pinning and the daily resurface, against a fake Discord ----

const { MessageType } = require('discord.js')
const { makeDiscord } = require('./helpers')

const BOT = '700000000000000000'
const MEMBER = '800000000000000000'
// November 2026 is Eastern Standard Time, UTC-5.
const eastern = (day, hour, minute = 0) => Date.UTC(2026, 10, day, hour + 5, minute)

function setupLive ({ start = eastern(24, 12) } = {}) {
  const clock = makeClock(start)
  const timers = makeTimers(clock)
  const db = openDb(':memory:', { now: clock.now })
  const roster = createRoster({ now: clock.now })
  const staff = makeStaff()
  const discord = makeDiscord({ botId: BOT, guildId: '111111111111111111' })
  const ch = discord.makeChannel('444444444444444444')
  const list = createPlayerList({
    db, roster, staff, now: clock.now, timers, logger: quiet,
    getChannel: async () => ch,
    isConnected: () => true,
    botUserId: () => BOT,
    postHour: 18,
    tz: 'America/New_York',
  })
  const lists = () => ch.list.filter(m => m.author.id === BOT && m.type === MessageType.Default)
  const notices = () => ch.list.filter(m => m.type === MessageType.ChannelPinnedMessage)
  const say = text => discord.add(ch, { authorId: MEMBER, type: MessageType.Default, content: text })
  return { clock, timers, db, roster, staff, discord, ch, list, lists, notices, say }
}

test('the first list is pinned and its pin notice is deleted', async () => {
  const c = setupLive()
  c.list.start()
  await c.timers.advance(5_000)
  assert.equal(c.lists().length, 1)
  assert.ok(c.lists()[0].pinned)
  assert.equal(c.notices().length, 0)
  assert.equal(c.db.getState(KEY), c.lists()[0].id)
  c.list.stop()
})

test('a list from before pinning existed gets pinned on its next edit', async () => {
  const c = setupLive()
  const old = c.discord.add(c.ch, { authorId: BOT, type: MessageType.Default })
  c.db.setState(KEY, old.id)
  c.list.start()
  await c.timers.advance(5_000)
  assert.equal(c.lists().length, 1)
  assert.ok(old.pinned)
  assert.equal(c.notices().length, 0)
  c.list.stop()
})

test('once a day at 18:00 Eastern the list is posted again at the bottom, pinned, and the old copy deleted', async () => {
  const c = setupLive()
  c.list.start()
  await c.timers.advance(5_000)
  const first = c.lists()[0]
  c.say('hello')
  c.say('anyone on?')

  await c.timers.advance(eastern(24, 17, 55) - c.clock.now())
  assert.equal(c.lists()[0].id, first.id, 'not before the post hour')

  await c.timers.advance(10 * 60_000) // the next self-heal lands after 18:00
  const [fresh] = c.lists()
  assert.equal(c.lists().length, 1, 'the old copy is gone')
  assert.notEqual(fresh.id, first.id)
  assert.ok(fresh.pinned)
  assert.equal(c.ch.list.at(-1).id, fresh.id, 'it is the newest message')
  assert.equal(c.notices().length, 0)
  assert.equal(c.db.getState(KEY), fresh.id)
  assert.equal(c.db.getState('playerlist_last_repost_day'), '2026-11-24')
  assert.equal(c.ch.list.filter(m => m.author.id === MEMBER).length, 2, 'member messages are untouched')

  // Later the same evening: edits only, no second repost.
  c.say('later')
  c.roster.add({ xuid: '1', gamertag: 'Alpha' })
  c.list.changed()
  await c.timers.advance(60 * 60_000)
  assert.equal(c.lists().length, 1)
  assert.equal(c.lists()[0].id, fresh.id)
  assert.match(c.lists()[0].embeds[0].description, /Alpha/)

  // The next day it resurfaces again.
  c.say('next day')
  await c.timers.advance(eastern(25, 18, 15) - c.clock.now())
  assert.notEqual(c.lists()[0].id, fresh.id)
  assert.equal(c.ch.list.at(-1).id, c.lists()[0].id)
  c.list.stop()
})

test('a list that is already the newest message is only edited, and the day is recorded', async () => {
  const c = setupLive({ start: eastern(24, 17, 50) })
  c.list.start()
  await c.timers.advance(5_000)
  const first = c.lists()[0]
  await c.timers.advance(eastern(24, 18, 30) - c.clock.now())
  assert.equal(c.lists().length, 1)
  assert.equal(c.lists()[0].id, first.id)
  assert.equal(c.db.getState('playerlist_last_repost_day'), '2026-11-24')
  c.list.stop()
})

test('a bot that was down at 18:00 catches up until 21:59, but not later', async () => {
  const late = setupLive({ start: eastern(24, 21, 30) })
  const old = late.discord.add(late.ch, { authorId: BOT, type: MessageType.Default })
  late.db.setState(KEY, old.id)
  late.say('hi')
  late.list.start()
  await late.timers.advance(5_000)
  assert.notEqual(late.lists()[0].id, old.id)
  late.list.stop()

  const tooLate = setupLive({ start: eastern(24, 22, 30) })
  const old2 = tooLate.discord.add(tooLate.ch, { authorId: BOT, type: MessageType.Default })
  tooLate.db.setState(KEY, old2.id)
  tooLate.say('hi')
  tooLate.list.start()
  await tooLate.timers.advance(5_000)
  assert.equal(tooLate.lists()[0].id, old2.id)
  tooLate.list.stop()
})

test('the resurface never deletes a message the bot did not write', async () => {
  const c = setupLive({ start: eastern(24, 18, 10) })
  const member = c.say('not the bot')
  c.db.setState(KEY, member.id)
  c.say('newer')
  c.list.start()
  await c.timers.advance(5_000)
  assert.ok(c.ch.list.includes(member), 'the member message is still there')
  assert.equal(c.lists().length, 1)
  assert.equal(c.db.getState(KEY), c.lists()[0].id)
  c.list.stop()
})

test('a list that cannot be pinned still posts and updates, with one staff alert', async () => {
  const c = setupLive()
  c.ch.pinError = Object.assign(new Error('Missing Permissions'), { code: 50013 })
  c.list.start()
  await c.timers.advance(5_000)
  c.roster.add({ xuid: '1', gamertag: 'Alpha' })
  c.list.changed()
  await c.timers.advance(30 * 60_000)
  assert.equal(c.lists().length, 1)
  assert.match(c.lists()[0].embeds[0].description, /Alpha/)
  assert.equal(c.staff.alerts.length, 1)
  assert.match(c.staff.alerts[0], /could not be pinned[\s\S]*Manage Messages/)
  c.list.stop()
})

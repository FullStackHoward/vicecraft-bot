'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createAnnouncer } = require('../lib/discord/announcer')
const { formatJoinLine, sanitizeName } = require('../lib/discord/format')
const { makeCfg, makeClock, makeTimers, assertNoMentions, HOSTILE } = require('./helpers')

function setup (env = {}, { known = () => true, online = () => 3 } = {}) {
  const clock = makeClock()
  const timers = makeTimers(clock)
  const sent = []
  const cfg = makeCfg(env)
  const announcer = createAnnouncer({ cfg, send: async p => { sent.push(p) }, isKnown: known, onlineCount: online, timers })
  return { announcer, sent, timers, clock }
}
const P = (xuid, gamertag) => ({ xuid, gamertag })
const text = p => p.embeds[0].description

test('check 7: three joins inside the batch window make one message', async () => {
  const { announcer, sent, timers } = setup()
  announcer.join(P('1', 'Alpha'))
  announcer.join(P('2', 'Bravo'))
  announcer.join(P('3', 'Charlie'))
  assert.equal(sent.length, 0)
  await timers.advance(2900)
  assert.equal(sent.length, 0)
  await timers.advance(200)
  assert.equal(sent.length, 1)
  assert.equal(text(sent[0]), formatJoinLine(['Alpha', 'Bravo', 'Charlie']))
  assert.equal(sent[0].embeds[0].footer.text, '3 online')
})

test('check 7: five joins collapse into "and N others"', async () => {
  const { announcer, sent, timers } = setup()
  for (let i = 1; i <= 5; i++) announcer.join(P(String(i), `Player${i}`))
  await timers.advance(3000)
  assert.equal(sent.length, 1)
  assert.equal(text(sent[0]), 'Player1, Player2 and 3 others joined the Realm')
})

test('check 7: JOIN_BATCH_SECONDS=0 posts each join at once', async () => {
  const { announcer, sent } = setup({ JOIN_BATCH_SECONDS: '0' })
  await announcer.join(P('1', 'Alpha'))
  await announcer.join(P('2', 'Bravo'))
  assert.equal(sent.length, 2)
  assert.equal(text(sent[0]), 'Alpha joined the Realm')
})

test('check 7: quiet rejoins are not announced', async () => {
  const { announcer, sent, timers } = setup()
  announcer.join(P('1', 'Alpha'), { quiet: true })
  assert.equal(timers.count(), 0)
  await timers.advance(10_000)
  assert.equal(sent.length, 0)
  // A quiet rejoin mixed into a batch is left out of the line.
  announcer.join(P('2', 'Bravo'))
  announcer.join(P('1', 'Alpha'), { quiet: true })
  await timers.advance(3000)
  assert.equal(text(sent[0]), 'Bravo joined the Realm')
})

test('ANNOUNCE_UNLINKED=false holds an unlinked player, then announces on linked()', async () => {
  const { announcer, sent, timers } = setup({ ANNOUNCE_UNLINKED: 'false' }, { known: () => false })
  announcer.join(P('1', 'Alpha'))
  await timers.advance(10_000)
  assert.equal(sent.length, 0)
  announcer.linked('1')
  await timers.advance(3000)
  assert.equal(sent.length, 1)
  assert.equal(text(sent[0]), 'Alpha joined the Realm')
  // Linking again does not announce twice.
  announcer.linked('1')
  await timers.advance(3000)
  assert.equal(sent.length, 1)
})

test('ANNOUNCE_UNLINKED=false still announces known players at once', async () => {
  const { announcer, sent, timers } = setup({ ANNOUNCE_UNLINKED: 'false' }, { known: x => x === '2' })
  announcer.join(P('1', 'Stranger'))
  announcer.join(P('2', 'Member'))
  await timers.advance(3000)
  assert.equal(text(sent[0]), 'Member joined the Realm')
})

test('a held player who leaves is never announced by a later linked()', async () => {
  const { announcer, sent, timers } = setup({ ANNOUNCE_UNLINKED: 'false' }, { known: () => false })
  announcer.join(P('1', 'Alpha'))
  announcer.leave(P('1', 'Alpha'))
  announcer.linked('1')
  await timers.advance(5000)
  assert.equal(sent.length, 0)
})

test('leaves are off by default and send only when ANNOUNCE_LEAVES=true', async () => {
  let s = setup()
  await s.announcer.leave(P('1', 'Alpha'))
  assert.equal(s.sent.length, 0)
  s = setup({ ANNOUNCE_LEAVES: 'true' })
  await s.announcer.leave(P('1', 'Alpha'))
  assert.equal(s.sent.length, 1)
  assert.equal(text(s.sent[0]), 'Alpha left the Realm')
})

test('a player who leaves inside the batch window is dropped from the batch', async () => {
  const { announcer, sent, timers } = setup()
  announcer.join(P('1', 'Alpha'))
  announcer.join(P('2', 'Bravo'))
  announcer.leave(P('1', 'Alpha'))
  await timers.advance(3000)
  assert.equal(text(sent[0]), 'Bravo joined the Realm')
})

test('reset() discards the batch and held players', async () => {
  const { announcer, sent, timers } = setup()
  announcer.join(P('1', 'Alpha'))
  announcer.reset()
  await timers.advance(5000)
  assert.equal(sent.length, 0)
})

test('hostile gamertags never put a mention in any payload', async () => {
  const { announcer, sent, timers } = setup({ ANNOUNCE_LEAVES: 'true', ANNOUNCE_UNLINKED: 'false' }, { known: () => true })
  HOSTILE.forEach((h, i) => announcer.join(P(String(i), h)))
  announcer.join(P('90', '@​everyone'))
  announcer.join(P('91', '<@&456>@everyone<#789>'))
  await timers.advance(3000)
  for (const h of HOSTILE) await announcer.leave(P('x', h))
  assert.ok(sent.length >= 2)
  for (const payload of sent) assertNoMentions(assert, payload, 'announcer payload')
  // And single-name lines too (JOIN_BATCH_SECONDS=0).
  const z = setup({ JOIN_BATCH_SECONDS: '0' })
  for (const h of HOSTILE) await z.announcer.join(P('1', h))
  for (const payload of z.sent) assertNoMentions(assert, payload, 'announcer payload')
  assert.equal(text(z.sent[0]), `${sanitizeName('@everyone', 32)} joined the Realm`)
})

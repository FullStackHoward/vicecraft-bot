'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { openDb } = require('../lib/core/db')
const { createLinks } = require('../lib/core/links')
const { makeClock } = require('./helpers')

function setup (ttlMinutes = 10) {
  const clock = makeClock()
  const db = openDb(':memory:', { now: clock.now })
  const links = createLinks({ db, ttlMinutes, now: clock.now })
  return { db, links, clock }
}
const chat = (code, senderName, senderXuid = '2535000001') => ({ message: `VC-${code}`, senderName, senderXuid })

test('check 8: the correct code from the claimed gamertag links', () => {
  const { links } = setup()
  const s = links.startLink('d1', 'Steve Miner')
  assert.ok(s.ok)
  const r = links.redeemFromChat(chat(s.code, 'steve miner'), () => null) // case-insensitive
  assert.equal(r.ok, true)
  assert.equal(r.discordId, 'd1')
  assert.equal(r.xuid, '2535000001')
  assert.equal(links.getByXuid('2535000001').discord_id, 'd1')
  assert.equal(links.getByDiscord('d1').method, 'chat_code')
})

test('check 8: the code is found inside a longer chat message and with or without the dash', () => {
  const { links } = setup()
  const s = links.startLink('d1', 'Steve')
  const r = links.redeemFromChat({ message: `hi here is my code ${s.display} thanks`, senderName: 'Steve', senderXuid: '5' })
  assert.equal(r.ok, true)
  const s2 = links.startLink('d2', 'Alex')
  assert.equal(links.redeemFromChat({ message: `VC${s2.code}`, senderName: 'Alex', senderXuid: '6' }).ok, true)
})

test('check 8: messages without a code return null', () => {
  const { links } = setup()
  assert.equal(links.redeemFromChat({ message: 'hello there', senderName: 'Steve', senderXuid: '5' }), null)
})

test('check 8: the same code from a different gamertag is rejected and stays usable', () => {
  const { links } = setup()
  const s = links.startLink('d1', 'Steve')
  const bad = links.redeemFromChat(chat(s.code, 'Mallory', '666'))
  assert.deepEqual([bad.ok, bad.reason], [false, 'wrong_sender'])
  assert.equal(links.getByXuid('666'), null)
  assert.equal(links.getByDiscord('d1'), null)
  assert.equal(links.redeemFromChat(chat(s.code, 'Steve', '5')).ok, true)
})

test('check 8: an unknown code is rejected', () => {
  const { links } = setup()
  const r = links.redeemFromChat(chat('AAAAAA', 'Steve'))
  assert.equal(r.reason, 'unknown_code')
})

test('check 8: an expired code is rejected', () => {
  const { links, clock } = setup(10)
  const s = links.startLink('d1', 'Steve')
  clock.t += 10 * 60_000 + 1
  const r = links.redeemFromChat(chat(s.code, 'Steve'))
  assert.deepEqual([r.ok, r.reason], [false, 'expired'])
  assert.equal(links.getByDiscord('d1'), null)
})

test('check 8: a code is valid right up to its expiry time', () => {
  const { links, clock } = setup(10)
  const s = links.startLink('d1', 'Steve')
  clock.t += 10 * 60_000
  assert.equal(links.redeemFromChat(chat(s.code, 'Steve')).ok, true)
})

test('check 8: code reuse is rejected', () => {
  const { links } = setup()
  const s = links.startLink('d1', 'Steve')
  assert.equal(links.redeemFromChat(chat(s.code, 'Steve', '5')).ok, true)
  const again = links.redeemFromChat(chat(s.code, 'Steve', '5'))
  assert.deepEqual([again.ok, again.reason], [false, 'used'])
})

test('check 8: asking for a new code invalidates the previous one', () => {
  const { links, db } = setup()
  const a = links.startLink('d1', 'Steve')
  const b = links.startLink('d1', 'Steve')
  assert.notEqual(a.code, b.code)
  assert.equal(links.redeemFromChat(chat(a.code, 'Steve', '5')).reason, 'used')
  assert.equal(links.redeemFromChat(chat(b.code, 'Steve', '5')).ok, true)
  assert.ok(db.healthy())
})

test('check 8: with an empty packet xuid the roster lookup supplies it', () => {
  const { links } = setup()
  const s = links.startLink('d1', 'Steve')
  let asked = null
  const r = links.redeemFromChat(chat(s.code, 'Steve', ''), name => { asked = name; return '777' })
  assert.equal(r.ok, true)
  assert.equal(asked, 'Steve')
  assert.equal(r.xuid, '777')
  assert.equal(links.getByXuid('777').discord_id, 'd1')
})

test('check 8: with no packet xuid and no roster entry the code is not consumed', () => {
  const { links } = setup()
  const s = links.startLink('d1', 'Steve')
  const r = links.redeemFromChat(chat(s.code, 'Steve', ''), () => null)
  assert.deepEqual([r.ok, r.reason], [false, 'no_xuid'])
  assert.equal(links.redeemFromChat(chat(s.code, 'Steve', '5')).ok, true)
})

test('check 8: an XUID already linked to another Discord user is rejected', () => {
  const { links } = setup()
  assert.equal(links.assign('other', '5', 'Steve', 'staff1').ok, true)
  const s = links.startLink('d1', 'Steve')
  const r = links.redeemFromChat(chat(s.code, 'Steve', '5'))
  assert.deepEqual([r.ok, r.reason], [false, 'xuid_taken'])
  assert.equal(links.getByXuid('5').discord_id, 'other')
  assert.equal(links.getByDiscord('d1'), null)
})

test('startLink rejects bad gamertags and already linked users', () => {
  const { links } = setup()
  assert.equal(links.startLink('d1', '@everyone!!').reason, 'bad_gamertag')
  assert.equal(links.startLink('d1', '').reason, 'bad_gamertag')
  links.assign('d1', '5', 'Steve', null)
  assert.equal(links.startLink('d1', 'Steve').reason, 'already_linked')
})

test('unlink removes the link and kills outstanding codes', () => {
  const { links } = setup()
  const s = links.startLink('d1', 'Steve')
  links.redeemFromChat(chat(s.code, 'Steve', '5'))
  assert.equal(links.unlink('d1').xuid, '5')
  assert.equal(links.getByXuid('5'), null)
  assert.equal(links.unlink('d1'), null)
})

test('Mode B: fileClaim records a claim, with the xuid when the roster has seen the name', () => {
  const { links, db, clock } = setup()
  const c1 = links.fileClaim('d1', 'Steve')
  assert.equal(c1.ok, true)
  assert.equal(c1.xuid, null)
  db.q.upsertSeen.run({ xuid: '42', gamertag: 'Alex', platform: '1', at: clock.now() })
  const c2 = links.fileClaim('d2', 'alex')
  assert.equal(c2.xuid, '42')
  assert.equal(links.fileClaim('d3', '!!').reason, 'bad_gamertag')
})

test('Mode B: approving a claim for a name never seen gives not_seen_yet, and works once seen', () => {
  const { links, db, clock } = setup()
  const { claimId } = links.fileClaim('d1', 'Steve')
  const early = links.decideClaim(claimId, true, 'staff1')
  assert.deepEqual([early.ok, early.reason], [false, 'not_seen_yet'])
  assert.equal(links.getByDiscord('d1'), null)
  db.q.upsertSeen.run({ xuid: '42', gamertag: 'Steve', platform: '1', at: clock.now() })
  const ok = links.decideClaim(claimId, true, 'staff1')
  assert.equal(ok.ok, true)
  assert.equal(ok.approved, true)
  assert.equal(links.getByDiscord('d1').xuid, '42')
  assert.equal(links.getByDiscord('d1').method, 'staff_claim')
  assert.equal(links.decideClaim(claimId, true, 'staff1').reason, 'already_decided')
})

test('Mode B: rejecting a claim links nothing and unknown claims are reported', () => {
  const { links } = setup()
  const { claimId } = links.fileClaim('d1', 'Steve')
  const r = links.decideClaim(claimId, false, 'staff1')
  assert.deepEqual([r.ok, r.approved], [true, false])
  assert.equal(links.getByDiscord('d1'), null)
  assert.equal(links.decideClaim(claimId, true, 'staff1').reason, 'already_decided')
  assert.equal(links.decideClaim(9999, true, 'staff1').reason, 'unknown_claim')
})

test('Mode B: approving a claim whose xuid belongs to someone else is refused', () => {
  const { links, db, clock } = setup()
  links.assign('other', '42', 'Steve', null)
  db.q.upsertSeen.run({ xuid: '42', gamertag: 'Steve', platform: '1', at: clock.now() })
  const { claimId } = links.fileClaim('d1', 'Steve')
  const r = links.decideClaim(claimId, true, 'staff1')
  assert.deepEqual([r.ok, r.reason], [false, 'xuid_taken'])
  assert.equal(links.getByXuid('42').discord_id, 'other')
})

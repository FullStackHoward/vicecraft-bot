'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { openDb } = require('../lib/core/db')
const { createLinks } = require('../lib/core/links')
const { createFeed, FeedAuthError } = require('../lib/core/feed')
const { createFeedPublisher } = require('../lib/discord/feedPublisher')
const { makeCfg, makeClock, makeMembership, makeStaff, makePublisher, assertNoMentions } = require('./helpers')

function setup (env = {}, { membership = makeMembership(), media } = {}) {
  const clock = makeClock()
  const db = openDb(':memory:', { now: clock.now })
  const staff = makeStaff()
  const publisher = makePublisher()
  const links = createLinks({ db, now: clock.now })
  const queue = []
  const source = {
    fetches: 0,
    async fetchSince (cursor) {
      source.fetches++
      source.lastCursor = cursor
      const next = queue.shift()
      if (next instanceof Error) throw next
      return next ?? { items: [], cursor: null }
    },
  }
  const fakeMedia = media ?? { calls: [], async fetchImage (url, opts) { fakeMedia.calls.push({ url, opts }); return { ok: true, buffer: Buffer.from('img'), filename: 'abc.png' } } }
  const cfg = makeCfg(env)
  const make = () => createFeed({ db, cfg, source, links, membership, publisher, media: fakeMedia, staff, now: clock.now })
  const feed = make()
  return { clock, db, staff, publisher, links, source, queue, media: fakeMedia, cfg, feed, make, membership }
}
let seq = 0
const item = (kind, over = {}) => ({ id: `i${++seq}`, at: 1_000 + seq, kind, text: `text ${seq}`, xuid: '10', gamertag: 'Steve', ...over })
const rows = (db, status) => db.raw.prepare('SELECT * FROM feed_items_posted WHERE status = ?').all(status)

// Run the baseline poll (empty) so later polls are live.
async function primed (ctx) {
  ctx.queue.push({ items: [], cursor: 'c0' })
  await ctx.feed.pollOnce()
}

test('13a: the first poll posts nothing and stores the existing item ids', async () => {
  const c = setup()
  const old = [item('milestone'), item('member_post'), item('first_join')]
  c.queue.push({ items: old, cursor: 'c1' })
  await c.feed.pollOnce()
  assert.equal(c.publisher.events.length + c.publisher.members.length + c.publisher.summaries.length + c.publisher.reviews.length, 0)
  assert.equal(rows(c.db, 'baseline').length, 3)
  for (const i of old) assert.ok(c.db.q.feedSeen.get(i.id))
  assert.equal(c.db.getFeedState('cursor'), 'c1')
  // Next poll shows only the new one.
  const fresh = item('milestone')
  c.queue.push({ items: [...old, fresh], cursor: 'c2' })
  await c.feed.pollOnce()
  assert.equal(c.source.lastCursor, 'c1')
  assert.equal(c.publisher.events.length, 1)
  assert.deepEqual(c.publisher.events[0].map(i => i.id), [fresh.id])
})

test('13a: FEED_BACKFILL_COUNT posts that many recent items on the first poll', async () => {
  const c = setup({ FEED_BACKFILL_COUNT: '1' })
  const a = item('milestone'); const b = item('milestone')
  c.queue.push({ items: [a, b], cursor: 'c1' })
  await c.feed.pollOnce()
  assert.equal(c.publisher.events.length, 1)
  assert.deepEqual(c.publisher.events[0].map(i => i.id), [b.id])
  assert.equal(rows(c.db, 'baseline').length, 1)
})

test('13b: the same item seen twice posts once', async () => {
  const c = setup()
  await primed(c)
  const it = item('milestone')
  c.queue.push({ items: [it], cursor: 'c1' }, { items: [it], cursor: 'c1' })
  await c.feed.pollOnce()
  await c.feed.pollOnce()
  assert.equal(c.publisher.events.length, 1)
  assert.equal(rows(c.db, 'posted').length, 1)
})

test('13b: after a restart (new feed object, same db) nothing is reposted', async () => {
  const c = setup()
  await primed(c)
  const it = item('milestone'); const post = item('member_post')
  c.links.assign('d1', '10', 'Steve', null)
  c.queue.push({ items: [it, post], cursor: 'c1' })
  await c.feed.pollOnce()
  assert.equal(c.publisher.events.length, 1)
  assert.equal(c.publisher.members.length, 1)
  const restarted = c.make()
  c.queue.push({ items: [it, post], cursor: 'c1' })
  await restarted.pollOnce()
  assert.equal(c.publisher.events.length, 1)
  assert.equal(c.publisher.members.length, 1)
})

test('13b: items are posted oldest first and the message id is stored', async () => {
  const c = setup()
  await primed(c)
  const newer = item('milestone', { at: 5000 }); const older = item('milestone', { at: 4000 })
  c.queue.push({ items: [newer, older], cursor: 'c1' })
  await c.feed.pollOnce()
  assert.deepEqual(c.publisher.events[0].map(i => i.id), [older.id, newer.id])
  assert.ok(c.db.q.feedSeen.get(older.id).discord_message_id)
})

test('13c: a malformed item is logged once and skipped, without throwing', async () => {
  const c = setup()
  await primed(c)
  const bad = [{ id: 7, kind: 'milestone', at: 1 }, { id: 'x', kind: 'weird', at: 1, raw: { secret: 'shape' } }, null, { id: 'y', kind: 'milestone', at: 'soon' }, { id: 'z', kind: 'milestone', at: 1, xuid: 'abc' }]
  c.queue.push({ items: bad, cursor: 'c1' })
  await assert.doesNotReject(c.feed.pollOnce())
  assert.equal(c.staff.logs.length, bad.length)
  assert.equal(c.publisher.events.length, 0)
  // Seeing the same malformed items again logs nothing new.
  c.queue.push({ items: bad, cursor: 'c2' })
  await c.feed.pollOnce()
  assert.equal(c.staff.logs.length, bad.length)
  // A good item in the same batch is still posted.
  const good = item('milestone')
  c.queue.push({ items: [bad[1], good], cursor: 'c3' })
  await c.feed.pollOnce()
  assert.equal(c.publisher.events.length, 1)
})

test('13c: a non-array result is treated as no items', async () => {
  const c = setup()
  await primed(c)
  c.queue.push({ items: 'nope', cursor: 'c1' })
  await assert.doesNotReject(c.feed.pollOnce())
})

test('13d: the core passes hostile item text through unchanged (the publisher sanitizes)', async () => {
  const c = setup()
  await primed(c)
  const hostile = item('milestone', { text: '@everyone <@123> <@&456> <#789>', gamertag: '@everyone' })
  c.queue.push({ items: [hostile], cursor: 'c1' })
  await c.feed.pollOnce()
  assert.equal(c.publisher.events[0][0], hostile)
  assert.equal(c.publisher.events[0][0].text, '@everyone <@123> <@&456> <#789>')
})

function realPublisher (env = {}) {
  const sent = []
  const channel = { send: async payload => { sent.push(payload); return { id: '1' } } }
  const staff = makeStaff()
  const cfg = makeCfg(env)
  return { sent, staff, pub: createFeedPublisher({ cfg, getChannel: async () => channel, staff }) }
}
const HOSTILE_TEXT = 'hi @everyone @here <@123> <@!123> <@&456> <#789> </cmd:1> bye'

test('13d: feedPublisher output contains no mention syntax for hostile text and gamertags', async () => {
  const { pub, sent } = realPublisher()
  const hostile = { id: 'h', at: 1_700_000_000_000, kind: 'milestone', text: HOSTILE_TEXT, gamertag: '@everyone<@&456>', milestone: '<@123> diamonds' }
  await pub.postEvents([hostile, { ...hostile, kind: 'first_join' }])
  await pub.postMember({ ...hostile, kind: 'member_post' }, null)
  await pub.postMember({ ...hostile, kind: 'screenshot' }, { buffer: Buffer.from('x'), filename: 'a.png' })
  await pub.postEventSummary(3)
  assert.equal(sent.length, 4)
  for (const payload of sent) {
    const json = JSON.stringify(payload)
    for (const bad of ['@everyone', '@here', '<@', '<@&', '<#']) assert.ok(!json.includes(bad), `${bad} in ${json}`)
    assertNoMentions(assert, payload, 'feed payload')
    assert.deepEqual(payload.allowedMentions, { parse: [] })
  }
})

test('13d: staff review post is sanitized too', async () => {
  const { pub, staff } = realPublisher()
  await pub.postForReview({ id: 'h', at: 1_700_000_000_000, kind: 'member_post', text: HOSTILE_TEXT, gamertag: '@everyone' }, null)
  assert.equal(staff.raw.length, 1)
  assertNoMentions(assert, JSON.stringify(staff.raw[0].embeds), 'review embed')
})

test('13e: five failures in a row raise exactly one staff alert', async () => {
  const c = setup()
  await primed(c)
  for (let i = 0; i < 4; i++) c.queue.push(new Error('boom'))
  for (let i = 0; i < 4; i++) await c.feed.pollOnce()
  assert.equal(c.staff.alerts.length, 0)
  for (let i = 0; i < 3; i++) c.queue.push(new Error('boom'))
  for (let i = 0; i < 3; i++) await c.feed.pollOnce()
  assert.equal(c.staff.alerts.length, 1)
  assert.equal(c.feed.status().failures, 7)
})

test('13e: failures back off exponentially and a success resets the count', async () => {
  const c = setup()
  await primed(c)
  const delays = []
  for (let i = 0; i < 3; i++) { c.queue.push(new Error('429')); delays.push(await c.feed.pollOnce()) }
  assert.ok(delays[0] < delays[1] && delays[1] < delays[2])
  c.queue.push({ items: [], cursor: 'ok' })
  assert.equal(await c.feed.pollOnce(), 60_000)
  assert.equal(c.feed.status().failures, 0)
})

test('FeedAuthError pauses polling with a single alert', async () => {
  const c = setup()
  await primed(c)
  c.queue.push(new FeedAuthError('token expired'))
  await c.feed.pollOnce()
  assert.equal(c.staff.alerts.length, 1)
  assert.equal(c.feed.status().paused, true)
  const fetchesBefore = c.source.fetches
  await c.feed.pollOnce()
  await c.feed.pollOnce()
  assert.equal(c.source.fetches, fetchesBefore)
  assert.equal(c.staff.alerts.length, 1)
})

test('13f: a member post from an unlinked author is skipped, logged to staff, not posted', async () => {
  const c = setup()
  await primed(c)
  const stranger = item('member_post', { xuid: '999', gamertag: 'Stranger' })
  const noXuid = item('screenshot', { xuid: undefined })
  c.queue.push({ items: [stranger, noXuid], cursor: 'c1' })
  await c.feed.pollOnce()
  assert.equal(c.publisher.members.length, 0)
  assert.equal(rows(c.db, 'skipped_unlinked').length, 2)
  assert.equal(c.staff.logs.length, 2)
  assert.match(c.staff.logs[0], /unlinked author/)
})

test('13f: linked members and exempt authors are posted; a linked user who left Discord is not', async () => {
  const membership = makeMembership({ gone: 'not_member' })
  const c = setup({}, { membership })
  await primed(c)
  c.links.assign('d1', '10', 'Steve', null)
  c.links.assign('gone', '11', 'Leaver', null)
  c.db.q.addExempt.run('12', 'staff alt')
  c.queue.push({ items: [item('member_post', { xuid: '10' }), item('member_post', { xuid: '11' }), item('member_post', { xuid: '12' })], cursor: 'c1' })
  await c.feed.pollOnce()
  assert.deepEqual(c.publisher.members.map(m => m.item.xuid).sort(), ['10', '12'])
  assert.equal(rows(c.db, 'skipped_unlinked').length, 1)
})

test('13f: FEED_MEMBER_POSTS_REQUIRE_LINK=false posts strangers', async () => {
  const c = setup({ FEED_MEMBER_POSTS_REQUIRE_LINK: 'false' })
  await primed(c)
  c.queue.push({ items: [item('member_post', { xuid: '999' })], cursor: 'c1' })
  await c.feed.pollOnce()
  assert.equal(c.publisher.members.length, 1)
})

test('13f: a membership check that cannot complete is retried next poll, not recorded', async () => {
  const membership = makeMembership({ d1: 'unknown' })
  const c = setup({}, { membership })
  await primed(c)
  c.links.assign('d1', '10', 'Steve', null)
  const it = item('member_post', { xuid: '10' })
  c.queue.push({ items: [it], cursor: 'c1' })
  await c.feed.pollOnce()
  assert.equal(c.publisher.members.length, 0)
  assert.equal(c.db.q.feedSeen.get(it.id), undefined)
  membership.map.d1 = 'member'
  c.queue.push({ items: [it], cursor: 'c2' })
  await c.feed.pollOnce()
  assert.equal(c.publisher.members.length, 1)
})

test('13g: member text over the limit is cut; URLs and invites become [link removed]; markdown cannot form headings or hidden links', async () => {
  const { pub, sent } = realPublisher()
  const long = 'word '.repeat(300)
  await pub.postMember({ id: 'a', at: 1_700_000_000_000, kind: 'member_post', gamertag: 'Steve', text: long }, null)
  const desc = sent[0].embeds[0].description
  assert.ok(Array.from(desc).length <= 500, `description is ${Array.from(desc).length} chars`)

  const nasty = [
    'look https://evil.example/phish and discord.gg/abcdef and www.evil.com',
    '# Big heading',
    '## Second heading\n### third',
    '[click me](http://evil.example)',
    '> quote\n- list\n**bold** __under__ ~~strike~~ ||spoiler|| `code`',
  ].join('\n')
  await pub.postMember({ id: 'b', at: 1_700_000_000_000, kind: 'member_post', gamertag: 'Steve', text: nasty }, null)
  const d2 = sent[1].embeds[0].description
  assert.ok(d2.includes('[link removed]'))
  assert.ok(!/https?:/.test(d2), d2)
  assert.ok(!d2.includes('discord.gg'))
  assert.ok(!d2.includes('evil'))
  assert.ok(!/^\s*#/m.test(d2), `heading survives: ${d2}`)
  assert.ok(!/^\s*>/m.test(d2), `quote survives: ${d2}`)
  assert.ok(!d2.includes(']('), `hidden link survives: ${d2}`)
  assert.ok(!/(?<!\\)\*\*|(?<!\\)__|(?<!\\)\|\||(?<!\\)`/.test(d2), `unescaped markdown: ${d2}`)
})

test('13g: FEED_MAX_TEXT_CHARS is honoured and FEED_ALLOW_LINKS=true keeps links', async () => {
  const { pub, sent } = realPublisher({ FEED_MAX_TEXT_CHARS: '20', FEED_ALLOW_LINKS: 'true' })
  await pub.postMember({ id: 'a', at: 1_700_000_000_000, kind: 'member_post', gamertag: 'S', text: 'x'.repeat(100) }, null)
  assert.ok(Array.from(sent[0].embeds[0].description).length <= 20)
  await pub.postMember({ id: 'b', at: 1_700_000_000_000, kind: 'member_post', gamertag: 'S', text: 'see https://a.example' }, null)
  assert.ok(!sent[1].embeds[0].description.includes('[link removed]'))
})

test('13g: member image is attached under a bot-generated name, not a name from the post', async () => {
  const { pub, sent } = realPublisher()
  await pub.postMember({ id: 'a', at: 1_700_000_000_000, kind: 'screenshot', gamertag: 'S', text: 'hi', imageUrl: 'https://x/evil.exe' }, { buffer: Buffer.from('x'), filename: 'abc123.png' })
  assert.equal(sent[0].files[0].name, 'abc123.png')
  assert.equal(sent[0].embeds[0].image.url, 'attachment://abc123.png')
})

test('13h: an image fetch failure still posts the text', async () => {
  const media = { async fetchImage () { return { ok: false, reason: 'bad magic bytes' } } }
  const c = setup({}, { media })
  await primed(c)
  c.links.assign('d1', '10', 'Steve', null)
  c.queue.push({ items: [item('screenshot', { text: 'nice view', imageUrl: 'https://img.example/a' })], cursor: 'c1' })
  await c.feed.pollOnce()
  assert.equal(c.publisher.members.length, 1)
  assert.equal(c.publisher.members[0].image, null)
  assert.ok(c.staff.logs.some(l => l.includes('bad magic bytes')))
})

test('13h: an image fetch failure with no text records skipped_media and posts nothing', async () => {
  const media = { async fetchImage () { return { ok: false, reason: 'too large' } } }
  const c = setup({}, { media })
  await primed(c)
  c.links.assign('d1', '10', 'Steve', null)
  const it = item('screenshot', { text: '   ', imageUrl: 'https://img.example/a' })
  c.queue.push({ items: [it], cursor: 'c1' })
  await c.feed.pollOnce()
  assert.equal(c.publisher.members.length, 0)
  assert.equal(c.db.q.feedSeen.get(it.id).status, 'skipped_media')
})

test('13h: a good image is passed to the publisher with the configured fetch limits', async () => {
  const c = setup({ FEED_IMAGE_HOST_ALLOWLIST: 'Img.Example', FEED_MAX_IMAGE_BYTES: '1234' })
  await primed(c)
  c.links.assign('d1', '10', 'Steve', null)
  c.queue.push({ items: [item('screenshot', { imageUrl: 'https://img.example/a' })], cursor: 'c1' })
  await c.feed.pollOnce()
  assert.equal(c.publisher.members[0].image.filename, 'abc.png')
  assert.deepEqual(c.media.calls[0].opts.allowlist, ['img.example'])
  assert.equal(c.media.calls[0].opts.maxBytes, 1234)
})

test('13i: more than FEED_MAX_EVENTS_PER_HOUR events give one summary call per poll', async () => {
  const c = setup()
  await primed(c)
  const first = Array.from({ length: 35 }, (_, i) => item('milestone', { at: 10_000 + i }))
  c.queue.push({ items: first, cursor: 'c1' })
  await c.feed.pollOnce()
  assert.equal(c.publisher.events.length, 6) // 30 events, 5 per message
  assert.ok(c.publisher.events.every(g => g.length <= 5))
  assert.deepEqual(c.publisher.summaries, [5])
  assert.equal(rows(c.db, 'posted').length, 30)
  assert.equal(rows(c.db, 'summarized').length, 5)
  // Still inside the hour: the next poll posts no events, one summary line.
  const second = Array.from({ length: 4 }, (_, i) => item('first_join', { at: 20_000 + i }))
  c.clock.t += 60_000
  c.queue.push({ items: second, cursor: 'c2' })
  await c.feed.pollOnce()
  assert.equal(c.publisher.events.length, 6)
  assert.deepEqual(c.publisher.summaries, [5, 4])
  // After the hour passes there is room again.
  c.clock.t += 3600_000
  c.queue.push({ items: [item('milestone', { at: 30_000 })], cursor: 'c3' })
  await c.feed.pollOnce()
  assert.equal(c.publisher.events.length, 7)
})

test('13j: FEED_REVIEW_MEMBER_POSTS=true sends member posts to review, never to #minecraft', async () => {
  const c = setup({ FEED_REVIEW_MEMBER_POSTS: 'true' })
  await primed(c)
  c.links.assign('d1', '10', 'Steve', null)
  const it = item('member_post')
  c.queue.push({ items: [it], cursor: 'c1' })
  await c.feed.pollOnce()
  assert.equal(c.publisher.reviews.length, 1)
  assert.equal(c.publisher.members.length, 0)
  assert.equal(c.db.q.feedSeen.get(it.id).status, 'pending_review')
  assert.equal(c.feed.status().pendingReview, 1)
})

test('13j: realm events are unaffected by FEED_REVIEW_MEMBER_POSTS', async () => {
  const c = setup({ FEED_REVIEW_MEMBER_POSTS: 'true' })
  await primed(c)
  c.queue.push({ items: [item('milestone')], cursor: 'c1' })
  await c.feed.pollOnce()
  assert.equal(c.publisher.events.length, 1)
  assert.equal(c.publisher.reviews.length, 0)
})

test('FEED_KINDS filters kinds out and records them as skipped_kind', async () => {
  const c = setup({ FEED_KINDS: 'first_join' })
  await primed(c)
  c.links.assign('d1', '10', 'Steve', null)
  const items = [item('first_join'), item('milestone'), item('member_post'), item('screenshot')]
  c.queue.push({ items, cursor: 'c1' })
  await c.feed.pollOnce()
  assert.equal(c.publisher.events.length, 1)
  assert.deepEqual(c.publisher.events[0].map(i => i.kind), ['first_join'])
  assert.equal(c.publisher.members.length, 0)
  assert.equal(rows(c.db, 'skipped_kind').length, 3)
})

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const { createClubFeedSource, mapItem, humanize } = require('../lib/feed/clubFeed')
const { createFeedSource } = require('../lib/feed/source')
const { createFeed, FeedAuthError, validItem } = require('../lib/core/feed')
const { openDb } = require('../lib/core/db')
const { makeCfg, makeClock, makeStaff, makePublisher } = require('./helpers')

// Same shape as the real items saved by spike S5a
// (test/fixtures/feed/feed-page1.json), with made-up ids and no real names.
let n = 0
function rawEvent (code, over = {}) {
  n++
  const text = `There was a Realm Event. Check out the Story Feed in Minecraft to see what happened. ${code}`
  return {
    description: text,
    date: `2026-11-${String(10 + n).padStart(2, '0')}T12:00:00.0000000Z`,
    hasUgc: true,
    activityItemType: 'TextPost',
    contentType: 'System',
    shortDescription: 'said this',
    ugcCaption: text,
    itemText: text,
    feedItemId: `userposts.xboxlive.com/users/xuid(1000000000000001)/posts/fake${n}`,
    numViews: 3,
    hasLiked: false,
    timeline: { timelineType: 'Club' },
    authorInfo: { modernGamertag: 'OwnerPerson', name: 'OwnerPerson', authorType: 'User', id: '1000000000000001' },
    userXuid: '1000000000000001',
    postContentLocators: [{ locatorType: 'MinecraftContent', locatorUri: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}` }],
    ...over,
  }
}

test('humanize turns event codes into titles', () => {
  assert.equal(humanize('FirstAncientCityFound'), 'First ancient city found')
  assert.equal(humanize('NewMember'), 'New member')
})

test('NewMember maps to first_join with no player name attached', () => {
  const raw = rawEvent('NewMember')
  const item = mapItem(raw)
  assert.equal(item.kind, 'first_join')
  assert.equal(item.id, `club:${raw.postContentLocators[0].locatorUri}`)
  assert.equal(item.at, Date.parse(raw.date))
  assert.equal(item.gamertag, undefined, 'the author is not always the new member')
  assert.equal(item.xuid, undefined)
  assert.ok(validItem(item))
})

test('known First*Found codes map to milestones with the bot\'s own text', () => {
  const item = mapItem(rawEvent('FirstDiamondFound'))
  assert.equal(item.kind, 'milestone')
  assert.equal(item.milestone, 'First diamond found')
  assert.match(item.text, /their first diamond/)
  assert.doesNotMatch(item.text, /There was a Realm Event/, 'Xbox text is never reposted')
  assert.ok(validItem(item))
})

test('RealmCreated is skipped', () => {
  assert.equal(mapItem(rawEvent('RealmCreated')), null)
})

test('an unknown First*Found code becomes a generic milestone and is reported', () => {
  const seen = []
  const item = mapItem(rawEvent('FirstAncientCityFound'), { onUnknownCode: c => seen.push(c) })
  assert.equal(item.kind, 'milestone')
  assert.equal(item.milestone, 'First ancient city found')
  assert.match(item.text, /their first ancient city/)
  assert.deepEqual(seen, ['FirstAncientCityFound'])
})

test('a non-System item (e.g. a member post) is passed on as unknown, with no text', () => {
  const item = mapItem(rawEvent('Hello', { contentType: 'User', itemText: 'secret member text' }))
  assert.equal(item.kind, 'unknown')
  assert.equal(validItem(item), false)
  assert.doesNotMatch(JSON.stringify(item), /secret member text/)
  assert.deepEqual(item.raw, { activityItemType: 'TextPost', contentType: 'User', hasUgc: true, locatorType: 'MinecraftContent' })
})

test('a member\'s Story post (System, no locator, caption text) is skipped quietly', () => {
  const caption = { itemText: 'look at my base', description: 'look at my base', ugcCaption: 'look at my base' }
  assert.equal(mapItem(rawEvent('x', { ...caption, postContentLocators: undefined })), null)
  assert.equal(mapItem(rawEvent('x', { ...caption, postContentLocators: [] })), null)
  assert.equal(mapItem(rawEvent('x', { ...caption, itemText: undefined, postContentLocators: undefined })), null)
})

test('an event with no locator or no code is unknown, not guessed', () => {
  assert.equal(mapItem(rawEvent('NewMember', { postContentLocators: [] })).kind, 'unknown')
  assert.equal(mapItem(rawEvent('NewMember', { itemText: 'no code here.' })).kind, 'unknown')
})

// ---- the source ----

function fakeFetch (responses) {
  const f = async (url, init) => {
    f.calls.push({ url, init })
    const r = responses.shift() ?? { status: 200, body: { activityItems: [] } }
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body }
  }
  f.calls = []
  return f
}
const authflow = { async getXboxToken (rp) { authflow.rp = rp; return { userHash: 'uhs', XSTSToken: 'tok' } } }

test('fetchSince sends the S5a request and maps items', async () => {
  const fetchImpl = fakeFetch([{ status: 200, body: { numItems: 3, activityItems: [rawEvent('NewMember'), rawEvent('RealmCreated'), rawEvent('FirstDiamondFound')] } }])
  let clubLookups = 0
  const src = createClubFeedSource({ authflow, getClubId: async () => { clubLookups++; return 123456789 }, fetchImpl })
  const { items, cursor } = await src.fetchSince(null)
  assert.deepEqual(items.map(i => i.kind), ['first_join', 'milestone'])
  assert.equal(cursor, null)
  const { url, init } = fetchImpl.calls[0]
  assert.equal(url, 'https://avty.xboxlive.com/clubs/clubId(123456789)/activity/feed?numItems=20')
  assert.equal(init.method, 'GET')
  assert.equal(init.headers.Authorization, 'XBL3.0 x=uhs;tok')
  assert.equal(init.headers['x-xbl-contract-version'], '13')
  assert.equal(authflow.rp, 'http://xboxlive.com')
  await src.fetchSince(null)
  assert.equal(clubLookups, 1, 'the club id is looked up once')
})

test('fetchSince turns 401/403 and sign-in failures into FeedAuthError', async () => {
  const src = createClubFeedSource({ authflow, getClubId: async () => '1', fetchImpl: fakeFetch([{ status: 403, body: {} }]) })
  await assert.rejects(src.fetchSince(null), FeedAuthError)
  const broken = createClubFeedSource({ authflow: { async getXboxToken () { throw new Error('needs a fresh sign-in') } }, getClubId: async () => '1', fetchImpl: fakeFetch([]) })
  await assert.rejects(broken.fetchSince(null), FeedAuthError)
})

test('fetchSince fails on server errors, odd bodies and a missing club id', async () => {
  const s1 = createClubFeedSource({ authflow, getClubId: async () => '1', fetchImpl: fakeFetch([{ status: 500, body: {} }]) })
  await assert.rejects(s1.fetchSince(null), /HTTP 500/)
  const s2 = createClubFeedSource({ authflow, getClubId: async () => '1', fetchImpl: fakeFetch([{ status: 200, body: { nope: 1 } }]) })
  await assert.rejects(s2.fetchSince(null), /no activityItems/)
  const s3 = createClubFeedSource({ authflow, getClubId: async () => null, fetchImpl: fakeFetch([]) })
  await assert.rejects(s3.fetchSince(null), /no Xbox club id/)
})

test('unknown codes are reported once per code', async () => {
  const seen = []
  const fetchImpl = fakeFetch([
    { status: 200, body: { activityItems: [rawEvent('FirstThingFound'), rawEvent('FirstThingFound')] } },
    { status: 200, body: { activityItems: [rawEvent('FirstThingFound')] } },
  ])
  const src = createClubFeedSource({ authflow, getClubId: async () => '1', fetchImpl, onUnknownCode: c => seen.push(c) })
  await src.fetchSince(null)
  await src.fetchSince(null)
  assert.deepEqual(seen, ['FirstThingFound'])
})

test('createFeedSource: club-feed builds the source, empty stays off', () => {
  assert.equal(createFeedSource(makeCfg({ FEED_SOURCE: '' })), null)
  assert.throws(() => createFeedSource(makeCfg({ FEED_SOURCE: 'club-feed' })), /needs the observer sign-in/)
  const src = createFeedSource(makeCfg({ FEED_SOURCE: 'club-feed' }), { authflow, getClubId: async () => '1' })
  assert.equal(typeof src.fetchSince, 'function')
})

// ---- end to end through the feed pipeline ----

test('pipeline: first poll is a silent baseline, then only new events post, without names', async () => {
  const clock = makeClock()
  const db = openDb(':memory:', { now: clock.now })
  const staff = makeStaff()
  const publisher = makePublisher()
  const old = [rawEvent('RealmCreated'), rawEvent('FirstDiamondFound'), rawEvent('NewMember')]
  const fresh = rawEvent('FirstMushroomFieldFound')
  const member = rawEvent('x', { contentType: 'User' })
  const story = rawEvent('x', { itemText: 'look at my base', postContentLocators: undefined })
  const fetchImpl = fakeFetch([
    { status: 200, body: { activityItems: old } },
    { status: 200, body: { activityItems: [fresh, member, story, ...old] } },
    { status: 200, body: { activityItems: [fresh, member, story, ...old] } },
  ])
  const source = createClubFeedSource({ authflow, getClubId: async () => '1', fetchImpl })
  const feed = createFeed({ db, cfg: makeCfg({ FEED_SOURCE: 'club-feed' }), source, publisher, media: {}, staff, now: clock.now })

  await feed.pollOnce()
  assert.equal(publisher.events.length + publisher.members.length, 0, 'baseline posts nothing')

  await feed.pollOnce()
  assert.equal(publisher.events.length, 1)
  assert.equal(publisher.events[0].length, 1)
  assert.equal(publisher.events[0][0].milestone, 'First mushroom field found')
  assert.equal(publisher.events[0][0].gamertag, undefined)
  assert.equal(publisher.members.length, 0)
  assert.equal(staff.logs.filter(l => /unexpected shape/.test(l)).length, 1, 'the User post is reported once; the Story post is not reported')

  await feed.pollOnce()
  assert.equal(publisher.events.length, 1, 'nothing is posted twice')
  assert.equal(staff.logs.filter(l => /unexpected shape/.test(l)).length, 1)
})

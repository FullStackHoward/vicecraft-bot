'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const { createGamertagResolver, parseProfiles, PROFILE_URL } = require('../lib/realm/gamertags')
const { createRestPoller } = require('../lib/realm/poller')
const { makeClock } = require('./helpers')

// Same shape as the real response saved by spike S6b
// (test/fixtures/xbox/profile-settings.json), with made-up XUIDs and names.
const profileBody = (pairs) => ({
  profileUsers: pairs.map(([id, tag]) => ({
    id,
    hostId: id,
    settings: [{ id: 'Gamertag', value: tag }],
    isSponsoredUser: false,
  })),
})

const fakeAuthflow = () => ({ calls: 0, async getXboxToken (rp) { this.calls++; this.rp = rp; return { userHash: 'uhs', XSTSToken: 'tok' } } })

function fakeFetch (table, { fail = false } = {}) {
  const f = async (url, init) => {
    f.calls.push({ url, init, body: JSON.parse(init.body) })
    if (fail) return { ok: false, status: 503, json: async () => ({}) }
    const ids = JSON.parse(init.body).userIds
    return { ok: true, status: 200, json: async () => profileBody(ids.filter(id => table[id]).map(id => [id, table[id]])) }
  }
  f.calls = []
  return f
}

test('parseProfiles reads the S6b response shape', () => {
  const m = parseProfiles(profileBody([['1000000000000001', 'Alpha'], ['1000000000000002', '  ']]))
  assert.deepEqual([...m], [['1000000000000001', 'Alpha']])
  assert.equal(parseProfiles(null).size, 0)
  assert.equal(parseProfiles({ profileUsers: [{ id: 3 }] }).size, 0)
})

test('resolve sends the S6b request and returns names', async () => {
  const authflow = fakeAuthflow()
  const fetchImpl = fakeFetch({ 1: 'Alpha', 2: 'Bravo' })
  const r = createGamertagResolver({ authflow, fetchImpl })
  const names = await r.resolve(['1', '2', '3'])
  assert.deepEqual([...names], [['1', 'Alpha'], ['2', 'Bravo']])
  const call = fetchImpl.calls[0]
  assert.equal(call.url, PROFILE_URL)
  assert.equal(call.init.method, 'POST')
  assert.equal(call.init.headers.Authorization, 'XBL3.0 x=uhs;tok')
  assert.equal(call.init.headers['x-xbl-contract-version'], '2')
  assert.deepEqual(call.body, { userIds: ['1', '2', '3'], settings: ['Gamertag'] })
  assert.equal(authflow.rp, 'http://xboxlive.com')
})

test('known names are cached until the refresh interval passes', async () => {
  const clock = makeClock()
  const fetchImpl = fakeFetch({ 1: 'Alpha' })
  const r = createGamertagResolver({ authflow: fakeAuthflow(), fetchImpl, now: clock.now, refreshMs: 1000 })
  await r.resolve(['1'])
  await r.resolve(['1'])
  assert.equal(fetchImpl.calls.length, 1)
  clock.t += 1000
  await r.resolve(['1'])
  assert.equal(fetchImpl.calls.length, 2)
})

test('only XUIDs without a fresh name are looked up', async () => {
  const fetchImpl = fakeFetch({ 1: 'Alpha', 2: 'Bravo' })
  const r = createGamertagResolver({ authflow: fakeAuthflow(), fetchImpl })
  await r.resolve(['1'])
  await r.resolve(['1', '2'])
  assert.deepEqual(fetchImpl.calls[1].body.userIds, ['2'])
})

test('large lists are split into batches of 100', async () => {
  const table = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [String(i), `P${i}`]))
  const fetchImpl = fakeFetch(table)
  const r = createGamertagResolver({ authflow: fakeAuthflow(), fetchImpl })
  const names = await r.resolve(Object.keys(table))
  assert.equal(names.size, 150)
  assert.deepEqual(fetchImpl.calls.map(c => c.body.userIds.length), [100, 50])
})

test('a failed lookup falls back to saved names, reports once, and pauses retries', async () => {
  const clock = makeClock()
  const errors = []
  const fetchImpl = fakeFetch({}, { fail: true })
  const r = createGamertagResolver({
    authflow: fakeAuthflow(),
    fetchImpl,
    now: clock.now,
    retryMs: 60_000,
    cachedName: x => (x === '1' ? 'SavedAlpha' : null),
    onError: e => errors.push(e.message),
  })
  const names = await r.resolve(['1', '2'])
  assert.deepEqual([...names], [['1', 'SavedAlpha']])
  assert.equal(errors.length, 1)
  assert.match(errors[0], /HTTP 503/)
  await r.resolve(['1', '2'])
  assert.equal(fetchImpl.calls.length, 1, 'no retry while paused')
  clock.t += 60_000
  await r.resolve(['1', '2'])
  assert.equal(fetchImpl.calls.length, 2, 'retries after the pause')
})

test('a token failure never throws out of resolve', async () => {
  const errors = []
  const r = createGamertagResolver({
    authflow: { async getXboxToken () { throw new Error('needs a fresh sign-in') } },
    fetchImpl: fakeFetch({ 1: 'Alpha' }),
    onError: e => errors.push(e.message),
  })
  const names = await r.resolve(['1'])
  assert.equal(names.size, 0)
  assert.deepEqual(errors, ['needs a fresh sign-in'])
})

// ---- poller integration ----

// Shape returned by lib/realm/rest.js snapshot() for the S6 response: names are ''.
const realmWith = online => ({ players: online.map(([xuid, on]) => ({ xuid, name: '', online: on })) })

test('the poller fills empty names from the resolver, and only for online players', async () => {
  const asked = []
  const gamertags = { async resolve (x) { asked.push(x); return new Map([['1', 'Alpha']]) } }
  const p = createRestPoller({ rest: { getRealm: async () => realmWith([['1', true], ['2', true], ['3', false]]) }, gamertags })
  const polls = []
  p.on('poll', e => polls.push(e))
  await p.tick()
  assert.deepEqual(asked, [['1', '2']])
  assert.deepEqual(polls[0].online.map(o => [o.xuid, o.gamertag]), [['1', 'Alpha'], ['2', '']])
})

test('the poller still reports players when the resolver throws', async () => {
  const gamertags = { async resolve () { throw new Error('boom') } }
  const p = createRestPoller({ rest: { getRealm: async () => realmWith([['1', true]]) }, gamertags })
  const polls = []
  p.on('poll', e => polls.push(e))
  await p.tick()
  assert.deepEqual(polls[0].online.map(o => [o.xuid, o.gamertag]), [['1', '']])
})

test('the poller works without a resolver', async () => {
  const p = createRestPoller({ rest: { getRealm: async () => realmWith([['1', true]]) } })
  const polls = []
  p.on('poll', e => polls.push(e))
  await p.tick()
  assert.equal(polls[0].online[0].gamertag, '')
})

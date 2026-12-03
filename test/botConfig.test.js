'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { openDb } = require('../lib/core/db')
const { interpretResponse, fetchBotConfig, createBotConfig, CACHE_KEY, ALERT_AFTER_MS, ALERT_EVERY_MS } = require('../lib/botConfig')
const { makeClock, makeStaff } = require('./helpers')

const BODY = { community: 'vicegamers', minecraft: { channel_id: '444444444444444444', invite_url: 'https://realms.gg/x', link_unavailable: false } }
const quiet = { log () {}, warn () {}, error () {} }
const HOUR_MS = 60 * 60 * 1000

test('only a 2xx JSON object for vicegamers is ok', () => {
  assert.deepEqual(interpretResponse(200, JSON.stringify(BODY)), { status: 'ok', body: BODY })
  assert.equal(interpretResponse(403, '{}').status, 'unavailable')
  assert.equal(interpretResponse(500, JSON.stringify(BODY)).status, 'unavailable')
  assert.equal(interpretResponse(200, '<html>').status, 'unavailable')
  assert.equal(interpretResponse(200, '[]').status, 'unavailable')
  assert.equal(interpretResponse(200, 'null').status, 'unavailable')
  assert.equal(interpretResponse(200, JSON.stringify({ ...BODY, community: 'vicecreators' })).status, 'unavailable')
  assert.equal(interpretResponse(200, 'x'.repeat(1024 * 1024 + 1)).status, 'unavailable')
})

test('the request carries the secret header and asks for vicegamers', async () => {
  const calls = []
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return { status: 200, text: async () => JSON.stringify(BODY) } }
  const result = await fetchBotConfig({ secret: 's3cret', fetchImpl })
  assert.equal(result.status, 'ok')
  assert.equal(calls[0].url, 'https://api.vicers.net/api/bot-config/?community=vicegamers')
  assert.equal(calls[0].init.headers['X-Bot-Secret'], 's3cret')
  assert.equal(calls[0].init.method, 'GET')
})

test('no secret or a network error is unavailable, never a throw', async () => {
  assert.equal((await fetchBotConfig({ secret: '' })).status, 'unavailable')
  const result = await fetchBotConfig({ secret: 's', fetchImpl: async () => { throw new Error('ECONNREFUSED') } })
  assert.equal(result.status, 'unavailable')
  assert.match(result.reason, /ECONNREFUSED/)
})

function setup (results) {
  const clock = makeClock()
  const db = openDb(':memory:', { now: clock.now })
  const staff = makeStaff()
  const queue = [...results]
  const config = createBotConfig({ db, staff, now: clock.now, logger: quiet, fetchConfig: async () => queue.shift() ?? { status: 'unavailable', reason: 'down' } })
  return { clock, db, staff, config }
}

test('a good fetch is cached in the database and fresh', async () => {
  const c = setup([{ status: 'ok', body: BODY }])
  assert.deepEqual(c.config.get(), { config: null, fetchedAt: null, stale: true })
  await c.config.refresh()
  assert.deepEqual(c.config.get(), { config: BODY, fetchedAt: c.clock.now(), stale: false })
  assert.deepEqual(JSON.parse(c.db.getState(CACHE_KEY)).body, BODY)
})

test('an outage keeps the last good copy, flagged stale', async () => {
  const c = setup([{ status: 'ok', body: BODY }, { status: 'unavailable', reason: 'the API answered 502' }])
  await c.config.refresh()
  await c.config.refresh()
  assert.deepEqual(c.config.get().config, BODY)
  assert.equal(c.config.get().stale, true)
})

test('a restart reads the saved copy back, stale until the next good fetch', async () => {
  const c = setup([{ status: 'ok', body: BODY }])
  await c.config.refresh()
  const again = createBotConfig({ db: c.db, staff: c.staff, logger: quiet, fetchConfig: async () => ({ status: 'unavailable', reason: 'down' }) })
  assert.deepEqual(again.get().config, BODY)
  assert.equal(again.get().stale, true)
})

test('consumers run after every refresh, good or bad, and one failing does not stop the next', async () => {
  const c = setup([{ status: 'ok', body: BODY }, { status: 'unavailable', reason: 'down' }])
  const runs = []
  c.config.onRefresh(() => { throw new Error('boom') })
  c.config.onRefresh(() => runs.push(c.config.get().stale))
  await c.config.refresh()
  await c.config.refresh()
  assert.deepEqual(runs, [false, true])
})

test('staff hear after an hour of outage, at most every 6 hours, and when it recovers', async () => {
  const c = setup([{ status: 'ok', body: BODY }])
  await c.config.refresh()

  await c.config.refresh() // outage starts
  c.clock.t += ALERT_AFTER_MS - 1
  await c.config.refresh()
  assert.equal(c.staff.alerts.length, 0)

  c.clock.t += 1
  await c.config.refresh()
  assert.equal(c.staff.alerts.length, 1)
  assert.match(c.staff.alerts[0], /unreachable for over 1 hour /)
  assert.match(c.staff.alerts[0], /last good copy/)

  c.clock.t += ALERT_EVERY_MS - 1
  await c.config.refresh()
  assert.equal(c.staff.alerts.length, 1)
  c.clock.t += 1
  await c.config.refresh()
  assert.equal(c.staff.alerts.length, 2)
  assert.match(c.staff.alerts[1], /over 7 hours/)

  // Recover.
  const recovered = createBotConfig({ db: c.db, staff: c.staff, logger: quiet, now: c.clock.now, fetchConfig: async () => ({ status: 'ok', body: BODY }) })
  await recovered.refresh()
  assert.equal(c.staff.logs.length, 0, 'a fresh process never alerted, so it says nothing')
})

test('the recovery note follows an alert in the same process', async () => {
  const results = [{ status: 'unavailable', reason: 'down' }, { status: 'unavailable', reason: 'down' }, { status: 'ok', body: BODY }]
  const c = setup(results)
  await c.config.refresh()
  c.clock.t += HOUR_MS
  await c.config.refresh()
  assert.equal(c.staff.alerts.length, 1)
  assert.match(c.staff.alerts[0], /no saved copy/)
  await c.config.refresh()
  assert.equal(c.staff.logs.length, 1)
  assert.match(c.staff.logs[0], /reachable again/)
})

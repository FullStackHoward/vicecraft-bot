'use strict'

// Shared fakes for the unit tests. Not a test file (the glob is *.test.js).

const { loadConfig } = require('../lib/config')

const BASE_ENV = Object.freeze({
  ALLOWED_GUILD_IDS: '111111111111111111',
  MINECRAFT_CHANNEL_ID: '222222222222222222',
  STAFF_LOG_CHANNEL_ID: '333333333333333333',
  DB_PATH: ':memory:',
})

function makeCfg (over = {}) {
  return loadConfig({ ...BASE_ENV, ...over })
}

function makeClock (start = 1_000_000) {
  const clock = { t: start, now: () => clock.t }
  return clock
}

const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)) }

// Manually advanced timers tied to a clock. advance() moves the clock to each
// due timer in order, so timers that re-arm themselves behave like real ones.
function makeTimers (clock) {
  let seq = 0
  const all = []
  return {
    setTimeout (fn, ms) {
      const h = { id: ++seq, fn, due: clock.now() + ms, cleared: false, fired: false, unref () {} }
      all.push(h)
      return h
    },
    clearTimeout (h) { if (h) h.cleared = true },
    count () { return all.filter(h => !h.cleared && !h.fired).length },
    async advance (ms) {
      const target = clock.t + ms
      for (;;) {
        const next = all.filter(h => !h.cleared && !h.fired && h.due <= target).sort((a, b) => a.due - b.due || a.id - b.id)[0]
        if (!next) break
        clock.t = Math.max(clock.t, next.due)
        next.fired = true
        next.fn()
        await flush()
      }
      clock.t = target
      await flush()
    },
  }
}

function makeRest ({ failRemove = false } = {}) {
  const calls = { remove: [], ban: [], unban: [], getRealm: 0 }
  return {
    calls,
    async removePlayer (xuid) { calls.remove.push(String(xuid)); if (failRemove) throw new Error('rest down') },
    async banPlayer (xuid) { calls.ban.push(String(xuid)) },
    async unbanPlayer (xuid) { calls.unban.push(String(xuid)) },
    async getRealm () { calls.getRealm++; return {} },
  }
}

function makeMembership (map = {}, def = 'member') {
  const m = {
    map,
    def,
    calls: [],
    async check (id) { m.calls.push(id); return m.map[id] ?? m.def },
  }
  return m
}

function makeStaff () {
  const s = {
    logs: [],
    alerts: [],
    raw: [],
    log (t) { s.logs.push(t) },
    alert (t) { s.alerts.push(t) },
    async sendRaw (p) { s.raw.push(p); return { id: `raw-${s.raw.length}` } },
  }
  return s
}

function makePublisher () {
  let n = 0
  const p = {
    events: [], summaries: [], members: [], reviews: [],
    async postEvents (items) { p.events.push(items); return `m${++n}` },
    async postEventSummary (count) { p.summaries.push(count); return `m${++n}` },
    async postMember (item, image) { p.members.push({ item, image }); return `m${++n}` },
    async postForReview (item, image) { p.reviews.push({ item, image }); return `m${++n}` },
  }
  return p
}

function actionsOf (db, kind) {
  return db.raw.prepare('SELECT * FROM actions WHERE kind = ?').all(kind)
}

const HOSTILE = ['@everyone', '@here', '<@123>', '<@!123>', '<@&456>', '<#789>']
const FORBIDDEN = ['@everyone', '@here', '<@', '<@&', '<#']

function assertNoMentions (assert, value, label = '') {
  const s = typeof value === 'string' ? value : JSON.stringify(value)
  for (const bad of FORBIDDEN) assert.ok(!s.includes(bad), `${label} "${bad}" survived in ${s}`)
}

module.exports = { makeCfg, makeClock, makeTimers, makeRest, makeMembership, makeStaff, makePublisher, actionsOf, flush, HOSTILE, FORBIDDEN, assertNoMentions }

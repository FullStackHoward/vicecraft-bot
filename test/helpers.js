'use strict'

const { MessageType } = require('discord.js')

// Shared fakes for the unit tests. Not a test file (the glob is *.test.js).

const { loadConfig } = require('../lib/config')

const BASE_ENV = Object.freeze({
  GUILD_ID: '111111111111111111',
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

const HOSTILE = ['@everyone', '@here', '<@123>', '<@!123>', '<@&456>', '<#789>']
const FORBIDDEN = ['@everyone', '@here', '<@', '<@&', '<#']

function assertNoMentions (assert, value, label = '') {
  const s = typeof value === 'string' ? value : JSON.stringify(value)
  for (const bad of FORBIDDEN) assert.ok(!s.includes(bad), `${label} "${bad}" survived in ${s}`)
}

const unknownMessage = () => Object.assign(new Error('Unknown Message'), { code: 10008 })

// A fake Discord: channels hold messages oldest first; fetch({ limit }) returns newest first.
function makeDiscord ({ botId, guildId }) {
  let seq = 0
  const channels = new Map()

  function makeChannel (id, inGuild = guildId) {
    const ch = {
      id,
      guildId: inGuild,
      list: [],
      pinError: null,
      isTextBased: () => true,
      async send (payload) {
        return add(ch, { authorId: botId, type: MessageType.Default, ...payload })
      },
      messages: {
        async fetch (opts) {
          if (opts.message) {
            const m = ch.list.find(x => x.id === opts.message)
            if (!m) throw unknownMessage()
            return m
          }
          return new Map([...ch.list].reverse().slice(0, opts.limit).map(m => [m.id, m]))
        },
        async edit (id, payload) {
          const m = ch.list.find(x => x.id === id)
          if (!m) throw unknownMessage()
          return m.edit(payload)
        },
      },
    }
    channels.set(id, ch)
    return ch
  }

  function add (ch, { authorId, type, content = '', embeds, flags, allowedMentions }) {
    const m = {
      id: String(++seq).padStart(4, '0'),
      author: { id: authorId },
      type,
      content,
      embeds,
      flags,
      allowedMentions,
      pinned: false,
      deleted: false,
      async edit (payload) { Object.assign(m, payload); return m },
      async delete () {
        const i = ch.list.indexOf(m)
        if (i === -1) throw unknownMessage()
        ch.list.splice(i, 1)
        m.deleted = true
        m.pinned = false
      },
      async pin () {
        if (ch.pinError) throw ch.pinError
        m.pinned = true
        // Discord posts a "pinned a message" notice by whoever pinned.
        add(ch, { authorId: botId, type: MessageType.ChannelPinnedMessage })
      },
    }
    ch.list.push(m)
    return m
  }

  return { channels, makeChannel, add }
}

module.exports = { makeDiscord, unknownMessage, makeCfg, makeClock, makeTimers, makeStaff, makePublisher, flush, HOSTILE, FORBIDDEN, assertNoMentions }

'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { MessageType, MessageFlags } = require('discord.js')
const { openDb } = require('../lib/core/db')
const { createRealmPost, STATE_KEY } = require('../lib/discord/realmPost')
const copy = require('../lib/realmPost/copy')
const { makeClock, makeStaff } = require('./helpers')

const GUILD = '111111111111111111'
const OTHER_GUILD = '999999999999999999'
const BOT = '700000000000000000'
const MEMBER = '800000000000000000'
const CH_A = '444444444444444444'
const CH_B = '555555555555555555'
const CH_ELSEWHERE = '666666666666666666'
const LINK = 'https://realms.gg/AbCdEf123'
const quiet = { log () {}, warn () {}, error () {} }

// November 2026 is Eastern Standard Time, UTC-5.
const eastern = (day, hour, minute = 0) => Date.UTC(2026, 10, day, hour + 5, minute)

const unknownMessage = () => Object.assign(new Error('Unknown Message'), { code: 10008 })

// A fake Discord: channels hold messages oldest first; fetch({ limit }) returns newest first.
function makeDiscord () {
  let seq = 0
  const channels = new Map()

  function makeChannel (id, guildId = GUILD) {
    const ch = {
      id,
      guildId,
      list: [],
      pinError: null,
      isTextBased: () => true,
      async send (payload) {
        return add(ch, { authorId: BOT, type: MessageType.Default, ...payload })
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
      },
    }
    channels.set(id, ch)
    return ch
  }

  function add (ch, { authorId, type, content = '', flags, allowedMentions }) {
    const m = {
      id: String(++seq).padStart(4, '0'),
      author: { id: authorId },
      type,
      content,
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
        add(ch, { authorId: BOT, type: MessageType.ChannelPinnedMessage })
      },
    }
    ch.list.push(m)
    return m
  }

  return { channels, makeChannel, add }
}

function setup ({ section = { channel_id: CH_A, invite_url: LINK, link_unavailable: false }, start = eastern(24, 12) } = {}) {
  const clock = makeClock(start)
  const db = openDb(':memory:', { now: clock.now })
  const staff = makeStaff()
  const discord = makeDiscord()
  const a = discord.makeChannel(CH_A)
  const b = discord.makeChannel(CH_B)
  discord.makeChannel(CH_ELSEWHERE, OTHER_GUILD)
  const cfg = { config: { community: 'vicegamers', minecraft: section } }
  const botConfig = { get: () => ({ config: cfg.config, stale: false }) }
  const post = createRealmPost({
    db, botConfig, staff, guildId: GUILD, postHour: 18, tz: 'America/New_York', now: clock.now, logger: quiet,
    botUserId: () => BOT,
    getChannel: async id => {
      const ch = discord.channels.get(id)
      if (!ch) throw Object.assign(new Error('Unknown Channel'), { code: 10003 })
      return ch
    },
  })
  const setSection = s => { cfg.config = { community: 'vicegamers', minecraft: s } }
  const posts = ch => ch.list.filter(m => m.author.id === BOT && m.type === MessageType.Default)
  const pinNotices = ch => ch.list.filter(m => m.type === MessageType.ChannelPinnedMessage)
  return { clock, db, staff, discord, a, b, cfg, setSection, post, posts, pinNotices }
}

test('no section, or no channel id, posts nothing', async () => {
  const c = setup({ section: null })
  await c.post.pass()
  c.setSection({ channel_id: '', invite_url: LINK })
  await c.post.pass()
  assert.equal(c.a.list.length, 0)
  assert.equal(c.db.getState(STATE_KEY), null)
})

test('a filled-in row posts one pinned message with no pings and no preview, and sweeps the pin notice', async () => {
  const c = setup()
  await c.post.pass()
  const [m] = c.posts(c.a)
  assert.equal(c.posts(c.a).length, 1)
  assert.ok(m.pinned)
  assert.ok(m.content.includes(LINK))
  assert.deepEqual(m.allowedMentions, { parse: [] })
  assert.equal(m.flags, MessageFlags.SuppressEmbeds)
  assert.equal(c.pinNotices(c.a).length, 0)
  assert.equal(c.post.state().messageId, m.id)
  assert.equal(c.post.state().channelId, CH_A)
})

test('a second pass changes nothing', async () => {
  const c = setup()
  await c.post.pass()
  const before = c.a.list.map(m => m.id)
  await c.post.pass()
  assert.deepEqual(c.a.list.map(m => m.id), before)
})

test('a new link edits in place', async () => {
  const c = setup()
  await c.post.pass()
  const id = c.posts(c.a)[0].id
  c.setSection({ channel_id: CH_A, invite_url: 'https://realms.gg/NewOne', link_unavailable: false })
  await c.post.pass()
  assert.equal(c.posts(c.a).length, 1)
  assert.equal(c.posts(c.a)[0].id, id)
  assert.ok(c.posts(c.a)[0].content.includes('https://realms.gg/NewOne'))
  assert.equal(c.post.state().inviteUrl, 'https://realms.gg/NewOne')
})

test('the dead link switch swaps the link for the note, and back', async () => {
  const c = setup()
  await c.post.pass()
  c.setSection({ channel_id: CH_A, invite_url: LINK, link_unavailable: true })
  await c.post.pass()
  assert.ok(c.posts(c.a)[0].content.includes(copy.DEAD_LINK_NOTE))
  assert.ok(!c.posts(c.a)[0].content.includes(LINK))
  c.setSection({ channel_id: CH_A, invite_url: LINK, link_unavailable: false })
  await c.post.pass()
  assert.ok(c.posts(c.a)[0].content.includes(LINK))
  assert.equal(c.posts(c.a).length, 1)
})

test('clearing the link with the switch off leaves the post alone', async () => {
  const c = setup()
  await c.post.pass()
  const before = c.posts(c.a)[0].content
  c.setSection({ channel_id: CH_A, invite_url: '', link_unavailable: false })
  await c.post.pass()
  assert.equal(c.posts(c.a).length, 1)
  assert.equal(c.posts(c.a)[0].content, before)
})

test('a bad link from the API never reaches the channel, and staff are told once an hour', async () => {
  const c = setup()
  await c.post.pass()
  c.setSection({ channel_id: CH_A, invite_url: 'http://evil.example/<@&1>', link_unavailable: false })
  await c.post.pass()
  await c.post.pass()
  assert.ok(c.posts(c.a)[0].content.includes(LINK))
  assert.ok(!c.posts(c.a)[0].content.includes('evil'))
  assert.equal(c.staff.alerts.filter(a => /invalid invite_url/.test(a)).length, 1)
})

test('a post deleted by staff is posted again and pinned', async () => {
  const c = setup()
  await c.post.pass()
  await c.posts(c.a)[0].delete()
  await c.post.pass()
  assert.equal(c.posts(c.a).length, 1)
  assert.ok(c.posts(c.a)[0].pinned)
  assert.match(c.staff.logs.at(-1), /had been deleted/)
})

test('a channel change posts in the new channel and removes the old post', async () => {
  const c = setup()
  await c.post.pass()
  c.setSection({ channel_id: CH_B, invite_url: LINK, link_unavailable: false })
  await c.post.pass()
  assert.equal(c.posts(c.a).length, 0)
  assert.equal(c.posts(c.b).length, 1)
  assert.ok(c.posts(c.b)[0].pinned)
  assert.equal(c.pinNotices(c.b).length, 0)
  assert.equal(c.post.state().channelId, CH_B)
  assert.match(c.staff.logs.at(-1), /post is now in/)
})

test('a channel id from another server, or one the bot cannot see, posts nowhere', async () => {
  const c = setup({ section: { channel_id: CH_ELSEWHERE, invite_url: LINK } })
  await c.post.pass()
  c.setSection({ channel_id: '123456789012345678', invite_url: LINK })
  await c.post.pass()
  for (const ch of c.discord.channels.values()) assert.equal(ch.list.length, 0)
  assert.equal(c.staff.alerts.filter(a => /not a text channel in Vice Gamers/.test(a)).length, 2)
})

test('the daily resurface moves the post to the bottom, with exactly one pinned', async () => {
  const c = setup({ start: eastern(24, 12) })
  await c.post.pass()
  c.discord.add(c.a, { authorId: MEMBER, type: MessageType.Default, content: 'hi' })
  c.clock.t = eastern(24, 18, 5)
  await c.post.pass()
  const mine = c.posts(c.a)
  assert.equal(mine.length, 1)
  assert.equal(c.a.list.at(-1), mine[0])
  assert.ok(mine[0].pinned)
  assert.equal(c.a.list.filter(m => m.pinned).length, 1)
  assert.equal(c.pinNotices(c.a).length, 0)
  assert.equal(c.a.list.filter(m => m.author.id === MEMBER).length, 1, 'member messages are untouched')
  assert.equal(c.post.state().lastRepostDay, '2026-11-24')

  // Later the same evening: no second repost.
  c.discord.add(c.a, { authorId: MEMBER, type: MessageType.Default, content: 'again' })
  c.clock.t = eastern(24, 20)
  await c.post.pass()
  assert.equal(c.a.list.at(-1).content, 'again')
})

test('already the newest at the post hour: nothing new is posted, the day is recorded', async () => {
  const c = setup({ start: eastern(24, 12) })
  await c.post.pass()
  const id = c.posts(c.a)[0].id
  c.clock.t = eastern(24, 18)
  await c.post.pass()
  assert.equal(c.posts(c.a)[0].id, id)
  assert.equal(c.post.state().lastRepostDay, '2026-11-24')
})

test('a stray bot pin notice does not hide that the post is already the newest', async () => {
  const c = setup({ start: eastern(24, 12) })
  await c.post.pass()
  const id = c.posts(c.a)[0].id
  c.discord.add(c.a, { authorId: BOT, type: MessageType.ChannelPinnedMessage })
  c.clock.t = eastern(24, 18)
  await c.post.pass()
  assert.equal(c.posts(c.a)[0].id, id)
  assert.equal(c.pinNotices(c.a).length, 0)
})

test('a staff member\'s pin notice is never deleted', async () => {
  const c = setup({ start: eastern(24, 12) })
  await c.post.pass()
  c.discord.add(c.a, { authorId: MEMBER, type: MessageType.ChannelPinnedMessage })
  c.clock.t = eastern(24, 18)
  await c.post.pass()
  assert.equal(c.pinNotices(c.a).length, 1)
  assert.equal(c.pinNotices(c.a)[0].author.id, MEMBER)
})

test('a pin failure leaves the post up, unpinned, and tells staff', async () => {
  const c = setup()
  c.a.pinError = Object.assign(new Error('Missing Permissions'), { code: 50013 })
  await c.post.pass()
  assert.equal(c.posts(c.a).length, 1)
  assert.equal(c.posts(c.a)[0].pinned, false)
  assert.match(c.staff.alerts.at(-1), /could not be pinned.*Manage Messages/)
})

test('a saved message id the bot did not write is never deleted', async () => {
  const c = setup({ start: eastern(24, 12) })
  const member = c.discord.add(c.a, { authorId: MEMBER, type: MessageType.Default, content: 'mine' })
  c.db.setState(STATE_KEY, JSON.stringify({ channelId: CH_A, messageId: member.id, contentHash: 'x' }))
  c.discord.add(c.a, { authorId: MEMBER, type: MessageType.Default, content: 'newer' })
  c.clock.t = eastern(24, 18)
  await c.post.pass()
  assert.ok(c.a.list.includes(member))
})

test('a Discord error ends the pass without touching the post, and staff are told', async () => {
  const c = setup()
  await c.post.pass()
  const realFetch = c.a.messages.fetch
  c.a.messages.fetch = async () => { throw Object.assign(new Error('Service Unavailable'), { status: 503 }) }
  await c.post.pass()
  c.a.messages.fetch = realFetch
  assert.equal(c.posts(c.a).length, 1)
  assert.match(c.staff.alerts.at(-1), /could not be checked or updated/)
})

'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { MessageFlags } = require('discord.js')
const copy = require('../lib/realmPost/copy')
const decide = require('../lib/realmPost/decide')
const { makeCfg } = require('./helpers')

const LINK = 'https://realms.gg/AbCdEf123'
const CHANNEL = '444444444444444444'
const OTHER_CHANNEL = '555555555555555555'
const HOUR = 18
const TZ = 'America/New_York'

// November 2026 is Eastern Standard Time, UTC-5.
const eastern = (day, hour, minute = 0) => Date.UTC(2026, 10, day, hour + 5, minute)

// ---------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------

test('the link variant has the heading, five steps, the link once, and the PC note', () => {
  const text = copy.buildContent({ variant: 'link', inviteUrl: LINK })
  assert.ok(text.startsWith(copy.HEADING))
  for (const step of copy.STEPS) assert.ok(text.includes(step))
  assert.equal(text.split(LINK).length - 1, 1)
  assert.ok(text.includes('> 🔗 **Invite link:** '))
  assert.ok(text.endsWith(copy.PC_NOTE))
  assert.ok(!text.includes(copy.DEAD_LINK_NOTE))
})

test('the dead link variant has the note, no link, and no PC line', () => {
  const text = copy.buildContent({ variant: 'unavailable', inviteUrl: LINK })
  assert.ok(text.includes(`> ⚠️ **Invite link:** ${copy.DEAD_LINK_NOTE}`))
  assert.ok(!text.includes(LINK))
  assert.ok(!text.includes(copy.PC_NOTE))
})

test('the payload parses no mentions and suppresses embeds', () => {
  const payload = copy.buildPost({ variant: 'link', inviteUrl: LINK })
  assert.deepEqual(payload.allowedMentions, { parse: [] })
  assert.equal(payload.flags, MessageFlags.SuppressEmbeds)
  assert.ok(payload.content.length <= copy.MAX_CONTENT_LENGTH)
})

test('the link variant refuses to render without a link', () => {
  assert.throws(() => copy.buildContent({ variant: 'link' }))
})

test('the content hash changes with the variant and the link', () => {
  const hash = (variant, inviteUrl) => copy.contentHash(copy.buildContent({ variant, inviteUrl }))
  assert.equal(hash('link', LINK), hash('link', LINK))
  assert.notEqual(hash('link', LINK), hash('link', `${LINK}x`))
  assert.notEqual(hash('link', LINK), hash('unavailable'))
})

// ---------------------------------------------------------------------------
// Validation and state
// ---------------------------------------------------------------------------

test('validation of channel ids', () => {
  assert.equal(decide.checkChannelId('').status, 'blank')
  assert.equal(decide.checkChannelId(null).status, 'blank')
  assert.equal(decide.checkChannelId(CHANNEL).status, 'valid')
  assert.equal(decide.checkChannelId('1234').status, 'invalid')
  assert.equal(decide.checkChannelId(Number(CHANNEL)).status, 'invalid')
  assert.equal(decide.checkChannelId(`${CHANNEL} `).status, 'invalid')
})

test('validation of invite links', () => {
  assert.equal(decide.checkInviteUrl('').status, 'blank')
  assert.equal(decide.checkInviteUrl(LINK).status, 'valid')
  assert.equal(decide.checkInviteUrl('http://realms.gg/x').status, 'invalid')
  assert.equal(decide.checkInviteUrl('javascript:alert(1)').status, 'invalid')
  assert.equal(decide.checkInviteUrl('https://realms.gg/a b').status, 'invalid')
  assert.equal(decide.checkInviteUrl('https://realms.gg/<@123>').status, 'invalid')
  assert.equal(decide.checkInviteUrl(`https://realms.gg/${'a'.repeat(300)}`).status, 'invalid')
  assert.equal(decide.checkInviteUrl(42).status, 'invalid')
})

const derive = (section, lastGood) => decide.deriveState(section, decide.validateSection(section), lastGood)

test('no section, or a blank channel, is idle', () => {
  assert.equal(derive(null).state, 'idle')
  assert.equal(derive([]).state, 'idle')
  assert.equal(derive({ channel_id: '', invite_url: LINK }).state, 'idle')
})

test('channel, valid link, switch off is the link state', () => {
  assert.deepEqual(derive({ channel_id: CHANNEL, invite_url: LINK, link_unavailable: false }), { state: 'link', channelId: CHANNEL, inviteUrl: LINK, invalid: [] })
})

test('the switch on is the unavailable state, whatever the link', () => {
  assert.equal(derive({ channel_id: CHANNEL, invite_url: LINK, link_unavailable: true }).state, 'unavailable')
  assert.equal(derive({ channel_id: CHANNEL, invite_url: '', link_unavailable: true }).state, 'unavailable')
  assert.equal(derive({ channel_id: CHANNEL, invite_url: 'nonsense', link_unavailable: true }).state, 'unavailable')
})

test('channel set, switch off, blank link is empty', () => {
  assert.equal(derive({ channel_id: CHANNEL, invite_url: '', link_unavailable: false }).state, 'empty')
})

test('a bad link falls back to the last good one, or does nothing without one', () => {
  const bad = { channel_id: CHANNEL, invite_url: 'http://insecure', link_unavailable: false }
  assert.deepEqual(derive(bad, { inviteUrl: LINK }), { state: 'link', channelId: CHANNEL, inviteUrl: LINK, invalid: ['invite_url'] })
  assert.deepEqual(derive(bad, {}), { state: 'empty', channelId: CHANNEL, invalid: ['invite_url'] })
})

test('a bad channel id falls back to the last good one, or is idle without one', () => {
  const bad = { channel_id: 'nope', invite_url: LINK }
  assert.equal(derive(bad, { channelId: OTHER_CHANNEL }).channelId, OTHER_CHANNEL)
  assert.deepEqual(derive(bad, { channelId: OTHER_CHANNEL }).invalid, ['channel_id'])
  assert.deepEqual(derive(bad, {}), { state: 'idle', invalid: ['channel_id'] })
})

test('unknown keys in the section are ignored', () => {
  assert.equal(derive({ channel_id: CHANNEL, invite_url: LINK, something_new: 1 }).state, 'link')
})

// ---------------------------------------------------------------------------
// Repost window
// ---------------------------------------------------------------------------

test('the repost window runs from the post hour through hour plus three', () => {
  const due = (ms, last = null) => decide.isRepostDue(last, ms, HOUR, TZ)
  assert.equal(due(eastern(24, 17, 59)), false)
  assert.equal(due(eastern(24, 18, 0)), true)
  assert.equal(due(eastern(24, 21, 59)), true)
  assert.equal(due(eastern(24, 22, 0)), false)
  assert.equal(due(eastern(24, 18, 0), '2026-11-24'), false)
  assert.equal(due(eastern(24, 18, 0), '2026-11-23'), true)
})

test('the day is the Eastern day, not the UTC one', () => {
  // 21:30 Eastern on the 24th is 02:30 UTC on the 25th.
  const late = eastern(24, 21, 30)
  assert.equal(new Date(late).getUTCDate(), 25)
  assert.equal(decide.isRepostDue('2026-11-24', late, HOUR, TZ), false)
  assert.equal(decide.isRepostDue('2026-11-23', late, HOUR, TZ), true)
  assert.equal(decide.isRepostDue('2026-11-24', eastern(25, 18, 0), HOUR, TZ), true)
})

test('hour zero is a valid post hour, and midnight reads as hour zero', () => {
  assert.equal(decide.localHour(eastern(24, 0, 0), TZ), 0)
  assert.equal(decide.isRepostDue(null, eastern(24, 0, 30), 0, TZ), true)
  assert.equal(decide.isRepostDue(null, eastern(24, 4, 0), 0, TZ), false)
})

// ---------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------

const linkState = { state: 'link', channelId: CHANNEL, inviteUrl: LINK, invalid: [] }
const savedPost = (over = {}) => ({ channelId: CHANNEL, messageId: 'm1', contentHash: 'h1', inviteUrl: LINK, lastRepostDay: '2026-11-24', ...over })
const act = over => decide.decideAction({ derived: linkState, saved: savedPost(), contentHash: 'h1', messageExists: true, nowMs: eastern(24, 12), postHour: HOUR, tz: TZ, ...over })

test('idle and empty never act, even with a post saved', () => {
  assert.equal(act({ derived: { state: 'idle', invalid: [] } }).action, 'none')
  assert.equal(act({ derived: { state: 'empty', channelId: CHANNEL, invalid: [] } }).action, 'none')
})

test('no post yet: post', () => {
  assert.deepEqual(act({ saved: savedPost({ messageId: null }) }), { action: 'post', reason: 'first' })
})

test('a deleted post is posted again', () => {
  assert.deepEqual(act({ messageExists: false }), { action: 'post', reason: 'deleted' })
})

test('a changed channel moves the post', () => {
  assert.equal(act({ saved: savedPost({ channelId: OTHER_CHANNEL }) }).action, 'move')
})

test('a changed link or variant edits in place', () => {
  assert.equal(act({ contentHash: 'h2' }).action, 'edit')
})

test('nothing changed outside the window: keep', () => {
  assert.deepEqual(act({}), { action: 'keep' })
})

test('in the window and not the newest: repost', () => {
  assert.equal(act({ nowMs: eastern(25, 18), isNewest: false }).action, 'repost')
})

test('in the window and already the newest: record the day only', () => {
  assert.deepEqual(act({ nowMs: eastern(25, 18), isNewest: true }), { action: 'keep', markDay: true })
  assert.deepEqual(act({ nowMs: eastern(25, 18), isNewest: true, contentHash: 'h2' }), { action: 'edit', markDay: true })
})

test('already resurfaced today: no second repost', () => {
  assert.equal(act({ nowMs: eastern(24, 19), isNewest: false }).action, 'keep')
})

test('the dead link state acts like the link state', () => {
  assert.equal(act({ derived: { state: 'unavailable', channelId: CHANNEL, invalid: [] }, saved: savedPost({ messageId: null }) }).action, 'post')
})

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

test('the Realm post settings default to off, 18:00 Eastern', () => {
  const cfg = makeCfg()
  assert.equal(cfg.botApiSecret, '')
  assert.equal(cfg.realmPostHour, 18)
  assert.equal(cfg.realmPostTz, 'America/New_York')
  assert.equal(makeCfg({ REALM_POST_HOUR: '0' }).realmPostHour, 0)
})

test('a bad post hour or time zone stops the bot at boot', () => {
  assert.throws(() => makeCfg({ REALM_POST_HOUR: '24' }), /REALM_POST_HOUR/)
  assert.throws(() => makeCfg({ REALM_POST_TZ: 'Eastern Time' }), /REALM_POST_TZ/)
})

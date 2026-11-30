'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { loadConfig } = require('../lib/config')

const BASE = {
  ALLOWED_GUILD_IDS: '111111111111111111',
  MINECRAFT_CHANNEL_ID: '222222222222222222',
  STAFF_LOG_CHANNEL_ID: '333333333333333333',
  DB_PATH: ':memory:',
}
const load = (over = {}) => loadConfig({ ...BASE, ...over })

test('defaults match spec section 10', () => {
  const c = load()
  assert.equal(c.botMode, 'observer')
  assert.equal(c.webrtcBackend, 'auto')
  assert.equal(c.rosterPollSeconds, 30)
  assert.equal(c.enforcementMode, 'off')
  assert.equal(c.graceSeconds, 180)
  assert.equal(c.ingameNotice, true)
  assert.equal(c.banAfterRemovals, 3)
  assert.equal(c.removeOnLeave, true)
  assert.equal(c.sweepRemove, false)
  assert.equal(c.maxRemovalsPerHour, 8)
  assert.equal(c.maxPendingUnlinked, 15)
  assert.equal(c.startupQuietSeconds, 20)
  assert.equal(c.rejoinQuietSeconds, 120)
  assert.equal(c.joinBatchSeconds, 3)
  assert.equal(c.announceLeaves, false)
  assert.equal(c.announceUnlinked, true)
  assert.equal(c.feedPollSeconds, 60)
  assert.deepEqual(c.feedKinds, ['first_join', 'milestone', 'member_post', 'screenshot'])
  assert.equal(c.feedBackfillCount, 0)
  assert.equal(c.feedAlertAfterFailures, 5)
  assert.equal(c.feedMaxEventsPerHour, 30)
  assert.equal(c.feedMemberPostsRequireLink, true)
  assert.equal(c.feedReviewMemberPosts, false)
  assert.equal(c.feedAllowLinks, false)
  assert.equal(c.feedMaxTextChars, 500)
  assert.equal(c.feedMaxImageBytes, 8_000_000)
  assert.deepEqual(c.feedImageHostAllowlist, [])
  assert.equal(c.linkCodeTtlMinutes, 10)
  assert.equal(c.reconcileCron, '30 3 * * *')
  assert.equal(c.dbPath, ':memory:')
  assert.deepEqual(c.allowedGuildIds, ['111111111111111111'])
  assert.equal(c.minecraftChannelId, '222222222222222222')
  assert.equal(c.staffLogChannelId, '333333333333333333')
})

test('overrides are parsed with the right types', () => {
  const c = load({
    ENFORCEMENT_MODE: 'dry-run', GRACE_SECONDS: '60', ANNOUNCE_UNLINKED: 'false', INGAME_NOTICE: 'no',
    FEED_KINDS: 'first_join, milestone', FEED_IMAGE_HOST_ALLOWLIST: 'A.example,b.example',
    ALLOWED_GUILD_IDS: '111111111111111111,444444444444444444', BOT_MODE: 'rest', EXEMPT_XUIDS: '1,2',
  })
  assert.equal(c.enforcementMode, 'dry-run')
  assert.equal(c.graceSeconds, 60)
  assert.equal(c.announceUnlinked, false)
  assert.equal(c.ingameNotice, false)
  assert.deepEqual(c.feedKinds, ['first_join', 'milestone'])
  assert.deepEqual(c.feedImageHostAllowlist, ['a.example', 'b.example'])
  assert.equal(c.allowedGuildIds.length, 2)
  assert.equal(c.botMode, 'rest')
  assert.deepEqual(c.exemptXuids, ['1', '2'])
})

test('empty strings fall back to defaults', () => {
  const c = load({ GRACE_SECONDS: '', ENFORCEMENT_MODE: '', FEED_KINDS: '' })
  assert.equal(c.graceSeconds, 180)
  assert.equal(c.enforcementMode, 'off')
  assert.equal(c.feedKinds.length, 4)
})

test('missing required values throw', () => {
  for (const key of ['ALLOWED_GUILD_IDS', 'MINECRAFT_CHANNEL_ID', 'STAFF_LOG_CHANNEL_ID', 'DB_PATH']) {
    const env = { ...BASE }
    delete env[key]
    assert.throws(() => loadConfig(env), new RegExp(key.split('_')[0] === 'DB' ? 'DB_PATH' : key), key)
  }
})

test('bad values throw', () => {
  const bad = {
    ALLOWED_GUILD_IDS: '123',
    MINECRAFT_CHANNEL_ID: 'not-a-number',
    STAFF_LOG_CHANNEL_ID: '1234567890123456789012',
    ENFORCEMENT_MODE: 'maybe',
    BOT_MODE: 'both',
    WEBRTC_BACKEND: 'x',
    REST_CREDENTIAL: 'admin',
    GRACE_SECONDS: '10',
    ROSTER_POLL_SECONDS: '5',
    FEED_POLL_SECONDS: '10',
    FEED_BACKFILL_COUNT: '26',
    FEED_MAX_TEXT_CHARS: '0',
    FEED_MAX_EVENTS_PER_HOUR: '0',
    LINK_CODE_TTL_MINUTES: '61',
    MAX_REMOVALS_PER_HOUR: '0',
    MAX_PENDING_UNLINKED: 'many',
    BAN_AFTER_REMOVALS: '-1',
    JOIN_BATCH_SECONDS: '1.5',
    ANNOUNCE_LEAVES: 'maybe',
    FEED_ALLOW_LINKS: '2',
    FEED_KINDS: 'first_join,nope',
    EXEMPT_XUIDS: 'abc',
    STAFF_ROLE_IDS: '12',
  }
  for (const [k, v] of Object.entries(bad)) {
    assert.throws(() => load({ [k]: v }), Error, `${k}=${v} should throw`)
  }
})

test('error messages name the offending setting', () => {
  assert.throws(() => load({ GRACE_SECONDS: 'soon' }), /GRACE_SECONDS/)
  assert.throws(() => load({ ENFORCEMENT_MODE: 'maybe' }), /ENFORCEMENT_MODE/)
})

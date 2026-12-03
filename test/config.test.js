'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { loadConfig } = require('../lib/config')

const BASE = {
  GUILD_ID: '111111111111111111',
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
  assert.equal(c.rejoinQuietSeconds, 120)
  assert.equal(c.joinBatchSeconds, 3)
  assert.equal(c.announceLeaves, false)
  assert.equal(c.restCredential, 'observer')
  assert.equal(c.feedPollSeconds, 60)
  assert.deepEqual(c.feedKinds, ['first_join', 'milestone', 'member_post', 'screenshot'])
  assert.equal(c.feedBackfillCount, 0)
  assert.equal(c.feedAlertAfterFailures, 5)
  assert.equal(c.feedMaxEventsPerHour, 30)
  assert.equal(c.feedReviewMemberPosts, false)
  assert.equal(c.feedAllowLinks, false)
  assert.equal(c.feedMaxTextChars, 500)
  assert.equal(c.feedMaxImageBytes, 8_000_000)
  assert.deepEqual(c.feedImageHostAllowlist, [])
  assert.equal(c.dbPath, ':memory:')
  assert.equal(c.guildId, '111111111111111111')
  assert.equal(c.minecraftChannelId, '222222222222222222')
  assert.equal(c.staffLogChannelId, '333333333333333333')
})

test('overrides are parsed with the right types', () => {
  const c = load({
    REJOIN_QUIET_SECONDS: '60', ANNOUNCE_LEAVES: 'yes', FEED_REVIEW_MEMBER_POSTS: 'true',
    FEED_KINDS: 'first_join, milestone', FEED_IMAGE_HOST_ALLOWLIST: 'A.example,b.example',
    BOT_MODE: 'rest', REALM_ID: '12345', REST_CREDENTIAL: 'owner',
  })
  assert.equal(c.rejoinQuietSeconds, 60)
  assert.equal(c.announceLeaves, true)
  assert.equal(c.feedReviewMemberPosts, true)
  assert.deepEqual(c.feedKinds, ['first_join', 'milestone'])
  assert.deepEqual(c.feedImageHostAllowlist, ['a.example', 'b.example'])
  assert.equal(c.botMode, 'rest')
  assert.equal(c.restCredential, 'owner')
})

test('empty strings fall back to defaults', () => {
  const c = load({ REJOIN_QUIET_SECONDS: '', BOT_MODE: '', FEED_KINDS: '' })
  assert.equal(c.rejoinQuietSeconds, 120)
  assert.equal(c.botMode, 'observer')
  assert.equal(c.feedKinds.length, 4)
})

test('missing required values throw', () => {
  for (const key of ['GUILD_ID', 'MINECRAFT_CHANNEL_ID', 'STAFF_LOG_CHANNEL_ID', 'DB_PATH']) {
    const env = { ...BASE }
    delete env[key]
    assert.throws(() => loadConfig(env), new RegExp(key.split('_')[0] === 'DB' ? 'DB_PATH' : key), key)
  }
})

test('Mode B needs REALM_ID; Mode A does not', () => {
  assert.throws(() => load({ BOT_MODE: 'rest' }), /REALM_ID/)
  assert.equal(load({ BOT_MODE: 'rest', REALM_ID: '12345' }).realmId, '12345')
  assert.equal(load({ BOT_MODE: 'observer' }).realmId, '')
})

test('removed enforcement and linking settings are ignored, not used', () => {
  const c = load({ ENFORCEMENT_MODE: 'on', EXEMPT_XUIDS: '1', LINK_CODE_TTL_MINUTES: '5', RECONCILE_CRON: '* * * * *' })
  for (const key of ['enforcementMode', 'exemptXuids', 'linkCodeTtlMinutes', 'reconcileCron', 'graceSeconds', 'maxRemovalsPerHour', 'feedMemberPostsRequireLink', 'announceUnlinked']) {
    assert.equal(key in c, false, key)
  }
})

test('bad values throw', () => {
  const bad = {
    GUILD_ID: '123',
    MINECRAFT_CHANNEL_ID: 'not-a-number',
    STAFF_LOG_CHANNEL_ID: '1234567890123456789012',
    BOT_MODE: 'both',
    WEBRTC_BACKEND: 'x',
    REST_CREDENTIAL: 'admin',
    ROSTER_POLL_SECONDS: '5',
    REJOIN_QUIET_SECONDS: '-1',
    FEED_POLL_SECONDS: '10',
    FEED_BACKFILL_COUNT: '26',
    FEED_MAX_TEXT_CHARS: '0',
    FEED_MAX_EVENTS_PER_HOUR: '0',
    JOIN_BATCH_SECONDS: '1.5',
    ANNOUNCE_LEAVES: 'maybe',
    FEED_ALLOW_LINKS: '2',
    FEED_KINDS: 'first_join,nope',
    STAFF_ROLE_IDS: '12',
  }
  for (const [k, v] of Object.entries(bad)) {
    assert.throws(() => load({ [k]: v }), Error, `${k}=${v} should throw`)
  }
})

test('error messages name the offending setting', () => {
  assert.throws(() => load({ ROSTER_POLL_SECONDS: 'soon' }), /ROSTER_POLL_SECONDS/)
  assert.throws(() => load({ BOT_MODE: 'maybe' }), /BOT_MODE/)
})

test('PLAYERLIST_CHANNEL_ID defaults to null, accepts a snowflake, rejects junk', () => {
  assert.equal(load().playerlistChannelId, null)
  assert.equal(load({ PLAYERLIST_CHANNEL_ID: '' }).playerlistChannelId, null)
  assert.equal(load({ PLAYERLIST_CHANNEL_ID: '444444444444444444' }).playerlistChannelId, '444444444444444444')
  assert.throws(() => load({ PLAYERLIST_CHANNEL_ID: 'not-an-id' }), /PLAYERLIST_CHANNEL_ID/)
  assert.throws(() => load({ PLAYERLIST_CHANNEL_ID: '123' }), /PLAYERLIST_CHANNEL_ID/)
})

test('GUILD_ID is one server; a list or the old ALLOWED_GUILD_IDS is refused', () => {
  assert.throws(() => load({ GUILD_ID: '111111111111111111,444444444444444444' }), /GUILD_ID takes one server id/)
  assert.throws(() => load({ ALLOWED_GUILD_IDS: '111111111111111111' }), /replaced by GUILD_ID/)
})

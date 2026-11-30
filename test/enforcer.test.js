'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { openDb } = require('../lib/core/db')
const { createLinks } = require('../lib/core/links')
const { createEnforcer } = require('../lib/core/enforcer')
const { makeCfg, makeClock, makeTimers, makeRest, makeMembership, makeStaff, actionsOf, flush } = require('./helpers')

function setup (env = {}, { dbPath = ':memory:', membership = makeMembership(), mode, notices } = {}) {
  const clock = makeClock()
  const timers = makeTimers(clock)
  const db = openDb(dbPath, { now: clock.now })
  const rest = makeRest()
  const staff = makeStaff()
  const links = createLinks({ db, now: clock.now })
  const cfg = makeCfg({ ENFORCEMENT_MODE: 'on', ...env })
  const enforcer = createEnforcer({
    db, cfg, rest, links, membership, staff, now: clock.now, timers,
    isOnline: () => true,
    sendIngameNotice: notices ? p => notices.push(p) : null,
  })
  if (mode) enforcer.setMode(mode, 'test')
  enforcer.markConnected()
  return { clock, timers, db, rest, staff, links, cfg, enforcer, membership }
}
const P = (xuid, gamertag = `Player${xuid}`) => ({ xuid, gamertag })
const GRACE = 180_000

test('check 4: dry-run produces dryrun_remove rows and zero REST removal calls', async () => {
  const { enforcer, timers, rest, db, staff } = setup({ ENFORCEMENT_MODE: 'dry-run' })
  assert.equal(enforcer.getMode(), 'dry-run')
  assert.equal(await enforcer.evaluate(P('1')), 'pending')
  await timers.advance(GRACE + 1000)
  const rows = actionsOf(db, 'dryrun_remove')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].xuid, '1')
  assert.equal(rest.calls.remove.length, 0)
  assert.equal(rest.calls.ban.length, 0)
  assert.equal(actionsOf(db, 'remove').length, 0)
  assert.ok(staff.logs.some(l => l.includes('[dry-run]')))
})

test('mode off: nothing removed, nothing logged as removal', async () => {
  const { enforcer, timers, rest, db } = setup({ ENFORCEMENT_MODE: 'off' })
  await enforcer.evaluate(P('1'))
  await timers.advance(GRACE + 1000)
  assert.equal(rest.calls.remove.length, 0)
  assert.equal(actionsOf(db, 'dryrun_remove').length, 0)
})

test('check 5: deleting the sqlite file stops enforcement and alerts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vicebot-'))
  const dbPath = path.join(dir, 'bot.sqlite')
  try {
    const { enforcer, timers, rest, staff, db } = setup({}, { dbPath, mode: 'on' })
    assert.equal(enforcer.getMode(), 'on')
    assert.equal(db.healthy(), true)
    assert.equal(await enforcer.evaluate(P('1')), 'pending')
    for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { force: true })
    assert.equal(db.healthy(), false)
    await timers.advance(GRACE + 1000)
    assert.equal(rest.calls.remove.length, 0)
    assert.equal(rest.calls.ban.length, 0)
    assert.ok(staff.alerts.some(a => /Database unavailable/.test(a)))
    // New joins are not evaluated either.
    const before = staff.alerts.length
    assert.equal(await enforcer.evaluate(P('2')), 'db_unhealthy')
    assert.ok(staff.alerts.length > before)
    assert.equal(await enforcer.removeNow('3', 'x', 'test', 'staff'), 'db_unhealthy')
    assert.equal(rest.calls.remove.length, 0)
    enforcer.stop()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('check 9: a link inside the grace window cancels the removal', async () => {
  const { enforcer, timers, rest, links, db } = setup()
  assert.equal(await enforcer.evaluate(P('1', 'Steve')), 'pending')
  assert.equal(enforcer.status().pending.length, 1)
  await timers.advance(60_000)
  links.assign('d1', '1', 'Steve', null)
  await enforcer.onLinked('1', 'Steve')
  assert.equal(enforcer.status().pending.length, 0)
  await timers.advance(GRACE)
  assert.equal(rest.calls.remove.length, 0)
  assert.equal(actionsOf(db, 'remove').length, 0)
})

test('check 9: a link made without onLinked is still caught by the deadline re-check', async () => {
  const { enforcer, timers, rest, links } = setup()
  await enforcer.evaluate(P('1', 'Steve'))
  links.assign('d1', '1', 'Steve', null)
  await timers.advance(GRACE + 1000)
  assert.equal(rest.calls.remove.length, 0)
})

test('check 9: no link means removal exactly at the deadline, not before', async () => {
  const { enforcer, timers, rest, db } = setup()
  await enforcer.evaluate(P('1', 'Steve'))
  await timers.advance(GRACE - 1000)
  assert.equal(rest.calls.remove.length, 0)
  await timers.advance(1000)
  assert.deepEqual(rest.calls.remove, ['1'])
  const rows = actionsOf(db, 'remove')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].result, 'ok')
})

test('a player who is no longer online at the deadline is not removed', async () => {
  const clock = makeClock(); const timers = makeTimers(clock)
  const db = openDb(':memory:'); const rest = makeRest(); const staff = makeStaff()
  const enforcer = createEnforcer({
    db, cfg: makeCfg({ ENFORCEMENT_MODE: 'on' }), rest, links: createLinks({ db, now: clock.now }),
    membership: makeMembership(), staff, now: clock.now, timers, isOnline: () => false,
  })
  enforcer.markConnected()
  await enforcer.evaluate(P('1'))
  await timers.advance(GRACE + 1000)
  assert.equal(rest.calls.remove.length, 0)
})

test('in-game notice is sent once when INGAME_NOTICE=true and the mode is not off', async () => {
  const notices = []
  const { enforcer } = setup({}, { notices })
  await enforcer.evaluate(P('1'))
  await enforcer.evaluate(P('1'))
  assert.equal(notices.length, 1)
  const off = []
  const s2 = setup({ ENFORCEMENT_MODE: 'off' }, { notices: off })
  await s2.enforcer.evaluate(P('2'))
  assert.equal(off.length, 0)
})

test('check 10: membership unknown allows the player and alerts staff', async () => {
  const membership = makeMembership({ d1: 'unknown' })
  const { enforcer, timers, rest, links, staff, db } = setup({}, { membership })
  links.assign('d1', '1', 'Steve', null)
  assert.equal(await enforcer.evaluate(P('1', 'Steve')), 'allowed')
  assert.equal(enforcer.status().pending.length, 0)
  assert.equal(staff.alerts.length, 1)
  assert.match(staff.alerts[0], /fail open/)
  await timers.advance(GRACE + 1000)
  assert.equal(rest.calls.remove.length, 0)
  assert.equal(actionsOf(db, 'fail_open').length, 1)
})

test('linked member of an allowed guild is allowed with no timer', async () => {
  const { enforcer, links, timers } = setup()
  links.assign('d1', '1', 'Steve', null)
  assert.equal(await enforcer.evaluate(P('1', 'Steve')), 'allowed')
  assert.equal(timers.count(), 0)
})

test('a linked player whose Discord user left is pending and removed at the deadline', async () => {
  const membership = makeMembership({ d1: 'not_member' })
  const { enforcer, links, timers, rest } = setup({}, { membership })
  links.assign('d1', '1', 'Steve', null)
  assert.equal(await enforcer.evaluate(P('1', 'Steve')), 'pending')
  await timers.advance(GRACE + 1000)
  assert.deepEqual(rest.calls.remove, ['1'])
})

test('check 11: onDiscordLeave with membership now not_member unlinks and removes', async () => {
  const membership = makeMembership({ d1: 'not_member' })
  const { enforcer, links, rest, db } = setup({}, { membership })
  links.assign('d1', '1', 'Steve', null)
  assert.equal(await enforcer.onDiscordLeave('d1'), 'removed')
  assert.equal(links.getByDiscord('d1'), null)
  assert.deepEqual(rest.calls.remove, ['1'])
  assert.equal(actionsOf(db, 'unlink').length, 1)
})

test('check 11: onDiscordLeave keeps the link when the user is still in another allowed guild or the check fails', async () => {
  const membership = makeMembership({ d1: 'member', d2: 'unknown' })
  const { enforcer, links, rest, staff } = setup({}, { membership })
  links.assign('d1', '1', 'A', null); links.assign('d2', '2', 'B', null)
  assert.equal(await enforcer.onDiscordLeave('d1'), 'kept')
  assert.equal(await enforcer.onDiscordLeave('d2'), 'kept')
  assert.equal(await enforcer.onDiscordLeave('nobody'), 'not_linked')
  assert.ok(links.getByDiscord('d1') && links.getByDiscord('d2'))
  assert.equal(rest.calls.remove.length, 0)
  assert.equal(staff.alerts.length, 1)
})

test('check 11: REMOVE_ON_LEAVE=false disables the trigger', async () => {
  const membership = makeMembership({ d1: 'not_member' })
  const { enforcer, links, rest } = setup({ REMOVE_ON_LEAVE: 'false' }, { membership })
  links.assign('d1', '1', 'A', null)
  assert.equal(await enforcer.onDiscordLeave('d1'), 'disabled')
  assert.ok(links.getByDiscord('d1'))
  assert.equal(rest.calls.remove.length, 0)
})

test('check 12: 9 removals in an hour: first 8 call REST, the 9th trips the breaker to dry-run and alerts', async () => {
  const { enforcer, rest, staff, db, clock } = setup({ BAN_AFTER_REMOVALS: '0' })
  const results = []
  for (let i = 1; i <= 9; i++) {
    results.push(await enforcer.removeNow(String(i), `P${i}`, 'test', 'system'))
    clock.t += 60_000
  }
  assert.deepEqual(results.slice(0, 8), Array(8).fill('removed'))
  assert.equal(results[8], 'breaker')
  assert.equal(rest.calls.remove.length, 8)
  assert.ok(!rest.calls.remove.includes('9'))
  assert.equal(enforcer.getMode(), 'dry-run')
  assert.ok(staff.alerts.some(a => /Circuit breaker/.test(a)))
  assert.equal(actionsOf(db, 'breaker_trip').length, 1)
  // Later removals stay dry-run until a human turns it back on.
  assert.equal(await enforcer.removeNow('10', 'P10', 'test', 'system'), 'dry-run')
  assert.equal(rest.calls.remove.length, 8)
})

test('check 12: removals older than an hour do not count toward the breaker', async () => {
  const { enforcer, rest, clock } = setup({ BAN_AFTER_REMOVALS: '0' })
  for (let i = 1; i <= 8; i++) await enforcer.removeNow(String(i), `P${i}`, 'test', 'system')
  clock.t += 3600_000 + 1000
  assert.equal(await enforcer.removeNow('9', 'P9', 'test', 'system'), 'removed')
  assert.equal(rest.calls.remove.length, 9)
})

test('check 13: 16 simultaneous unlinked players pending: no removals and one alert', async () => {
  const { enforcer, timers, rest, staff, db } = setup()
  for (let i = 1; i <= 16; i++) await enforcer.evaluate(P(String(i)))
  assert.equal(enforcer.status().pending.length, 16)
  await timers.advance(GRACE + 1000)
  assert.equal(rest.calls.remove.length, 0, 'mass-pending guard must skip every removal, not just the first')
  assert.equal(staff.alerts.length, 1)
  assert.equal(actionsOf(db, 'remove').length, 0)
})

test('check 13: exactly MAX_PENDING_UNLINKED (15) pending players are still enforced', async () => {
  const { enforcer, timers, rest, staff } = setup({ BAN_AFTER_REMOVALS: '0', MAX_REMOVALS_PER_HOUR: '50' })
  for (let i = 1; i <= 15; i++) await enforcer.evaluate(P(String(i)))
  await timers.advance(GRACE + 1000)
  assert.equal(rest.calls.remove.length, 15)
  assert.equal(staff.alerts.length, 0)
})

test('exempt, owner and self are never removed', async () => {
  const { enforcer, db, rest, timers } = setup()
  db.q.addExempt.run('100', 'other bot')
  enforcer.setOwner('200')
  enforcer.setSelf('300')
  assert.equal(await enforcer.evaluate(P('100')), 'allowed')
  assert.equal(await enforcer.evaluate(P('200')), 'allowed')
  assert.equal(await enforcer.evaluate(P('300')), 'ignored')
  for (const x of ['100', '200', '300']) assert.equal(await enforcer.removeNow(x, 'x', 'forced', 'staff'), 'exempt')
  await timers.advance(GRACE + 1000)
  assert.equal(rest.calls.remove.length, 0)
  assert.equal(enforcer.neverAct('100') && enforcer.neverAct('200') && enforcer.neverAct('300'), true)
})

test('a player who becomes exempt during the grace window is not removed', async () => {
  const { enforcer, db, rest, timers } = setup()
  await enforcer.evaluate(P('1'))
  db.q.addExempt.run('1', 'now staff')
  await timers.advance(GRACE + 1000)
  assert.equal(rest.calls.remove.length, 0)
})

test('quiet start: removal waits until STARTUP_QUIET_SECONDS after markConnected', async () => {
  const { enforcer, timers, rest } = setup({ GRACE_SECONDS: '30', STARTUP_QUIET_SECONDS: '60' })
  enforcer.markConnected()
  await enforcer.evaluate(P('1'))
  await timers.advance(30_000) // deadline reached, still inside the quiet window
  assert.equal(rest.calls.remove.length, 0)
  await timers.advance(29_000)
  assert.equal(rest.calls.remove.length, 0)
  await timers.advance(1_500)
  assert.deepEqual(rest.calls.remove, ['1'])
})

test('quiet start restarts on every reconnect', async () => {
  const { enforcer, timers, rest, clock } = setup({ GRACE_SECONDS: '30', STARTUP_QUIET_SECONDS: '20' })
  await enforcer.evaluate(P('1'))
  await timers.advance(25_000)
  enforcer.markConnected() // reconnect just before the deadline
  await timers.advance(6_000)
  assert.equal(rest.calls.remove.length, 0)
  await timers.advance(20_000)
  assert.equal(rest.calls.remove.length, 1)
  assert.ok(clock.t > 0)
})

test('ban only after BAN_AFTER_REMOVALS removals of the same XUID within 24 hours', async () => {
  const { enforcer, rest, db, clock } = setup({ BAN_AFTER_REMOVALS: '3', MAX_REMOVALS_PER_HOUR: '50' })
  await enforcer.removeNow('1', 'Steve', 'r', 'system')
  await enforcer.removeNow('1', 'Steve', 'r', 'system')
  assert.equal(rest.calls.ban.length, 0)
  await enforcer.removeNow('1', 'Steve', 'r', 'system')
  assert.deepEqual(rest.calls.ban, ['1'])
  assert.equal(actionsOf(db, 'ban').length, 1)
  await enforcer.removeNow('1', 'Steve', 'r', 'system')
  assert.equal(rest.calls.ban.length, 1, 'already banned: no second ban')
  // A different player is counted separately.
  await enforcer.removeNow('2', 'Alex', 'r', 'system')
  assert.equal(rest.calls.ban.length, 1)
  void clock
})

test('removals spread beyond 24 hours do not lead to a ban', async () => {
  const { enforcer, rest, clock } = setup({ BAN_AFTER_REMOVALS: '3', MAX_REMOVALS_PER_HOUR: '50' })
  for (let i = 0; i < 3; i++) {
    await enforcer.removeNow('1', 'Steve', 'r', 'system')
    clock.t += 13 * 3600_000
  }
  assert.equal(rest.calls.ban.length, 0)
})

test('BAN_AFTER_REMOVALS=0 never bans', async () => {
  const { enforcer, rest } = setup({ BAN_AFTER_REMOVALS: '0', MAX_REMOVALS_PER_HOUR: '50' })
  for (let i = 0; i < 5; i++) await enforcer.removeNow('1', 'Steve', 'r', 'system')
  assert.equal(rest.calls.ban.length, 0)
})

test('onLinked after a ban calls unbanPlayer; without a ban it does not', async () => {
  const { enforcer, rest, db } = setup({ BAN_AFTER_REMOVALS: '1' })
  await enforcer.onLinked('5', 'Nobody')
  assert.equal(rest.calls.unban.length, 0)
  await enforcer.removeNow('1', 'Steve', 'r', 'system')
  assert.deepEqual(rest.calls.ban, ['1'])
  await enforcer.onLinked('1', 'Steve')
  assert.deepEqual(rest.calls.unban, ['1'])
  assert.equal(actionsOf(db, 'unban').length, 1)
  await enforcer.onLinked('1', 'Steve')
  assert.equal(rest.calls.unban.length, 1, 'only once')
})

test('a failing REST removal is logged as an error and alerts staff', async () => {
  const { enforcer, rest, staff, db } = setup()
  rest.removePlayer = async () => { throw new Error('realms 500') }
  assert.equal(await enforcer.removeNow('1', 'Steve', 'r', 'system'), 'error')
  assert.equal(actionsOf(db, 'remove')[0].result.startsWith('error'), true)
  assert.equal(staff.alerts.length, 1)
})

test('a DB created this boot with ENFORCEMENT_MODE=on starts in dry-run and alerts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vicebot-'))
  const dbPath = path.join(dir, 'sub', 'new.sqlite') // does not exist yet
  try {
    const { enforcer, staff, db, rest, timers } = setup({ ENFORCEMENT_MODE: 'on' }, { dbPath })
    assert.equal(db.createdThisBoot, true)
    assert.equal(enforcer.getMode(), 'dry-run')
    assert.ok(staff.alerts.some(a => /created on this start/.test(a)))
    await enforcer.evaluate(P('1'))
    await timers.advance(GRACE + 1000)
    assert.equal(rest.calls.remove.length, 0)
    assert.equal(actionsOf(db, 'dryrun_remove').length, 1)
    enforcer.stop()
    db.close()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('an existing DB with ENFORCEMENT_MODE=on and no stored mode starts in on', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vicebot-'))
  const dbPath = path.join(dir, 'existing.sqlite')
  try {
    openDb(dbPath).close()
    const { enforcer, staff } = setup({ ENFORCEMENT_MODE: 'on' }, { dbPath })
    assert.equal(enforcer.getMode(), 'on')
    assert.equal(staff.alerts.length, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('stop() clears pending timers', async () => {
  const { enforcer, timers, rest } = setup()
  await enforcer.evaluate(P('1'))
  enforcer.stop()
  await timers.advance(GRACE * 2)
  await flush()
  assert.equal(rest.calls.remove.length, 0)
})

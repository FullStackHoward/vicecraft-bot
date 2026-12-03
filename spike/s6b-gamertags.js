'use strict'
// S6b: S6 showed getRealm returns name=null for every player. Can the observer's
// Xbox token turn the Realm's XUIDs into gamertags through the Xbox profile service?
// Read-only: one getRealm and one profile lookup. Changes nothing anywhere.
// Usage: node spike/s6b-gamertags.js --as observer [--realm <id>]
const lib = require('./lib')

const PROFILE_URL = 'https://profile.xboxlive.com/users/batch/profile/settings'
const SETTINGS = ['Gamertag', 'ModernGamertag', 'ModernGamertagSuffix', 'UniqueModernGamertag']

async function main () {
  const args = lib.parseArgs()
  const role = args.as
  if (!role) lib.fail('Pass --as observer|owner|test')
  const realmId = lib.realmIdFrom(args)
  const { log, close } = lib.createLogger('s6b-gamertags')
  const authflow = lib.makeAuthflow(role)

  const realm = await lib.makeRealmApi(authflow).getRealm(realmId)
  const xuids = (realm.players || []).map(p => String(p.uuid)).filter(x => /^\d{10,20}$/.test(x))
  log('realm_xuids', { role, count: xuids.length, online: (realm.players || []).filter(p => p.online === true).length })
  if (!xuids.length) lib.fail('getRealm returned no XUIDs to look up')

  const tok = await authflow.getXboxToken('http://xboxlive.com')
  lib.registerSecret(tok.XSTSToken)
  lib.registerSecret(tok.userHash)

  const started = Date.now()
  let res, body
  try {
    res = await fetch(PROFILE_URL, {
      method: 'POST',
      headers: {
        Authorization: `XBL3.0 x=${tok.userHash};${tok.XSTSToken}`,
        'x-xbl-contract-version': '2',
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Accept-Language': 'en-US'
      },
      body: JSON.stringify({ userIds: xuids, settings: SETTINGS }),
      signal: AbortSignal.timeout(20000)
    })
    const text = await res.text()
    try { body = JSON.parse(text) } catch { body = { nonJson: text.slice(0, 500) } }
  } catch (err) {
    log('profile_failed', { error: String(err?.message || err) })
    console.log('\nS6b RESULT: request FAILED (network). See spike/out.')
    close()
    process.exit(1)
  }

  const headers = {}
  for (const h of ['content-type', 'x-xbl-contract-version', 'retry-after', 'x-ratelimit-limit', 'x-ratelimit-remaining', 'ms-cv']) {
    if (res.headers.get(h) != null) headers[h] = res.headers.get(h)
  }
  const users = Array.isArray(body?.profileUsers) ? body.profileUsers : []
  const settingsOf = u => Object.fromEntries((u.settings || []).map(s => [s.id, s.value]))
  const resolved = users.filter(u => settingsOf(u).Gamertag)
  const summary = {
    status: res.status,
    ms: Date.now() - started,
    headers,
    topKeys: body && typeof body === 'object' ? Object.keys(body) : null,
    asked: xuids.length,
    returned: users.length,
    withGamertag: resolved.length,
    userKeys: users[0] ? Object.keys(users[0]) : null,
    settingIdsSeen: [...new Set(users.flatMap(u => (u.settings || []).map(s => s.id)))],
    idsMatchRequest: users.every(u => xuids.includes(String(u.id))),
    modernDiffersFromClassic: resolved.filter(u => { const s = settingsOf(u); return s.ModernGamertag && s.ModernGamertag !== s.Gamertag }).length
  }
  log('profile_summary', summary)
  const file = lib.saveFixture('xbox/profile-settings.json', { fetchedAs: role, fetchedAt: new Date().toISOString(), request: { url: PROFILE_URL, contract: '2', settings: SETTINGS, count: xuids.length }, status: res.status, headers, body })
  console.log(`\nSaved ${file}`)
  console.log(`S6b: HTTP ${summary.status} in ${summary.ms} ms, asked=${summary.asked} returned=${summary.returned} withGamertag=${summary.withGamertag} settings=${summary.settingIdsSeen.join(',')} idsMatch=${summary.idsMatchRequest} modernDiffers=${summary.modernDiffersFromClassic}`)
  close()
}

main().catch(err => { console.error('S6b failed:', lib.describeHttpError(err)); process.exit(1) })

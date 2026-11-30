'use strict'
// S5a: is the Realm Feed readable through the Realm's Xbox club? GET requests only.
// Usage: node spike/s5a-club-feed.js [--as owner|observer|test] [--realm <id>] [--club-id <id>]
//        [--feed-as observer] [--items 20] [--clubhub-contract 2] [--avty-contract 13]
// --as picks the credential used to look up clubId (default: try owner, then observer, whichever has env set).
// --feed-as picks whose Xbox token reads the feed (default observer).
const lib = require('./lib')

const TYPE_KEYS = /^(type|kind|itemtype|activitytype|activityitemtype|feeditemtype|contenttype|eventtype|category|subtype)$/i
const AUTHOR_KEYS = /(xuid|author|actor|sender|creator|poster|gamertag|userid|authorinfo)/i
const TEXT_KEYS = /^(text|message|description|caption|body|title|content|summary|localizedtext|rawtext)$/i
const URL_VALUE = /^https?:\/\//i

function walk (value, fn, path = '', depth = 0) {
  if (depth > 12 || value === null || value === undefined) return
  if (Array.isArray(value)) { value.forEach((v, i) => walk(v, fn, `${path}[${i}]`, depth + 1)); return }
  if (typeof value === 'object') { for (const [k, v] of Object.entries(value)) walk(v, fn, path ? `${path}.${k}` : k, depth + 1); return }
  fn(value, path)
}

// Removes URL query strings (signed URLs) from a deep copy and records which query parameter names existed.
function stripQueries (value, queryInfo) {
  if (typeof value === 'string' && URL_VALUE.test(value)) {
    const q = value.indexOf('?')
    if (q < 0) return value
    try {
      const u = new URL(value)
      queryInfo.push({ host: u.hostname, params: [...u.searchParams.keys()] })
    } catch {}
    return value.slice(0, q) + '?<stripped>'
  }
  if (Array.isArray(value)) return value.map(v => stripQueries(v, queryInfo))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, stripQueries(v, queryInfo)]))
  return value
}

function findItems (body) {
  if (Array.isArray(body)) return body
  if (!body || typeof body !== 'object') return []
  for (const key of ['activityItems', 'items', 'feedItems', 'activities', 'results', 'values']) {
    if (Array.isArray(body[key])) return body[key]
  }
  const firstArray = Object.values(body).find(v => Array.isArray(v) && v.length && typeof v[0] === 'object')
  return firstArray || []
}

function summariseItem (item, index) {
  const s = { index, topLevelKeys: Object.keys(item), typeFields: {}, authorFields: {}, textFields: {}, urls: [] }
  walk(item, (val, p) => {
    const leaf = p.split('.').pop().replace(/\[\d+\]/g, '')
    if (TYPE_KEYS.test(leaf) && typeof val !== 'object') s.typeFields[p] = val
    if (AUTHOR_KEYS.test(leaf) && typeof val !== 'object') s.authorFields[p] = val
    if (TEXT_KEYS.test(leaf) && typeof val === 'string') s.textFields[p] = val.length > 120 ? val.slice(0, 120) + '...' : val
    if (typeof val === 'string' && URL_VALUE.test(val)) {
      try {
        const u = new URL(val)
        s.urls.push({ path: p, host: u.hostname, ext: (u.pathname.match(/\.([a-z0-9]{2,5})$/i) || [])[1] || null, hasQuery: Boolean(u.search), queryParams: [...u.searchParams.keys()] })
      } catch {}
    }
  })
  return s
}

async function getJson (url, headers, log, label) {
  const started = Date.now()
  let res
  try {
    res = await fetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(20000) })
  } catch (err) {
    log(`${label}_network_error`, { error: err })
    return { ok: false, status: null, error: String(err.message) }
  }
  const text = await res.text()
  let body
  try { body = JSON.parse(text) } catch { body = text.slice(0, 20000) }
  const hdrs = {}
  for (const h of ['content-type', 'content-length', 'x-xbl-contract-version', 'retry-after', 'x-ms-request-id', 'cache-control']) {
    if (res.headers.get(h)) hdrs[h] = res.headers.get(h)
  }
  log(`${label}_response`, { status: res.status, ms: Date.now() - started, headers: hdrs, bytes: text.length })
  return { ok: res.ok, status: res.status, headers: hdrs, body }
}

async function findClubId (args, log) {
  if (args['club-id']) return { clubId: String(args['club-id']), via: '--club-id flag' }
  const realmId = lib.realmIdFrom(args)
  const roles = args.as ? [args.as] : ['owner', 'observer'].filter(lib.roleHasEnv)
  if (!roles.length) lib.fail('No credential for the clubId lookup. Set OWNER_AUTH_DIR or OBSERVER_AUTH_DIR, or pass --club-id.')
  for (const role of roles) {
    const api = lib.makeRealmApi(lib.makeAuthflow(role))
    try {
      const realm = await api.getRealm(realmId)
      log('clubId_getRealm', { role, clubId: realm.clubId ?? null })
      if (realm.clubId) return { clubId: String(realm.clubId), via: `getRealm as ${role}` }
    } catch (err) { log('clubId_getRealm_failed', { role, error: lib.describeHttpError(err) }) }
    try {
      const realms = await api.getRealms()
      const match = realms.find(r => String(r.id) === realmId)
      log('clubId_getRealms', { role, realmsReturned: realms.length, matched: Boolean(match), clubId: match?.clubId ?? null })
      if (match?.clubId) return { clubId: String(match.clubId), via: `getRealms as ${role}` }
    } catch (err) { log('clubId_getRealms_failed', { role, error: lib.describeHttpError(err) }) }
    if (process.env.REALM_INVITE_CODE?.trim()) {
      try {
        // invite=false: do NOT accept an invite as a side effect of looking.
        const realm = await api.getRealmFromInvite(process.env.REALM_INVITE_CODE.trim(), false)
        log('clubId_getRealmFromInvite', { role, clubId: realm.clubId ?? null })
        if (realm.clubId) return { clubId: String(realm.clubId), via: `getRealmFromInvite as ${role}` }
      } catch (err) { log('clubId_getRealmFromInvite_failed', { role, error: lib.describeHttpError(err) }) }
    }
  }
  return null
}

async function main () {
  const args = lib.parseArgs()
  const feedRole = args['feed-as'] || 'observer'
  const items = Number(args.items ?? 20)
  const clubhubContract = String(args['clubhub-contract'] ?? '2')
  const avtyContract = String(args['avty-contract'] ?? '13')
  const { log, close } = lib.createLogger('s5a-club-feed')

  const found = await findClubId(args, log)
  if (!found) {
    console.log('\nS5a RESULT: no clubId found by any route. Record this; S5b (capture) is next.')
    close()
    process.exit(1)
  }
  const clubId = found.clubId
  log('clubId_found', { clubId, via: found.via })

  // Xbox token for read-only GETs. Never logged; redact() would catch it anyway.
  const tok = await lib.makeAuthflow(feedRole).getXboxToken('http://xboxlive.com')
  lib.registerSecret(tok.XSTSToken)
  lib.registerSecret(tok.userHash)
  const auth = `XBL3.0 x=${tok.userHash};${tok.XSTSToken}`
  const base = { Authorization: auth, 'Accept-Language': 'en-US', Accept: 'application/json' }
  log('feed_identity', { feedRole, xuid: tok.userXUID })

  const calls = [
    { label: 'clubhub', file: 'feed/clubhub.json', contract: clubhubContract, url: `https://clubhub.xboxlive.com/clubs/ids(${encodeURIComponent(clubId)})/decoration/ClubPresence,Roster,Settings` },
    { label: 'feed', file: 'feed/feed-page1.json', contract: avtyContract, url: `https://avty.xboxlive.com/clubs/clubId(${encodeURIComponent(clubId)})/activity/feed?numItems=${items}` }
  ]
  const results = {}
  for (const c of calls) {
    log(`${c.label}_request`, { method: 'GET', url: c.url, contract: c.contract, as: feedRole })
    const r = await getJson(c.url, { ...base, 'x-xbl-contract-version': c.contract }, log, c.label)
    const queryInfo = []
    const stripped = stripQueries(r.body, queryInfo)
    const file = lib.saveFixture(c.file, { request: { method: 'GET', url: c.url, contract: c.contract, tokenOwner: feedRole }, status: r.status, headers: r.headers, body: stripped })
    console.log(`${c.label}: HTTP ${r.status ?? 'network error'} saved ${file}${queryInfo.length ? ` (stripped ${queryInfo.length} URL query strings)` : ''}`)
    if (!r.ok) console.log(`  body: ${lib.safeStringify(lib.redact(r.body)).slice(0, 600)}`)
    results[c.label] = { ...r, queryInfo } // body stays raw in memory for the summary; only the stripped copy is saved
  }

  // Club info summary
  const club = results.clubhub?.body?.clubs?.[0]
  if (club) {
    log('clubhub_summary', {
      topLevelKeys: Object.keys(club),
      name: club.name ?? club.profile?.name,
      rosterKeys: club.roster ? Object.keys(club.roster) : null,
      presenceKeys: club.clubPresence ? Object.keys(club.clubPresence) : null,
      settingsKeys: club.settings ? Object.keys(club.settings) : null
    })
  }

  // Feed summary
  const feedItems = findItems(results.feed?.body)
  const summaries = feedItems.map((it, i) => summariseItem(it, i))
  const hosts = {}
  for (const s of summaries) for (const u of s.urls) hosts[u.host] = (hosts[u.host] || 0) + 1
  for (const q of results.feed?.queryInfo || []) hosts[q.host] = hosts[q.host] || 0
  log('feed_summary', { itemCount: feedItems.length, topLevelBodyKeys: results.feed?.body && typeof results.feed.body === 'object' ? Object.keys(results.feed.body) : null, imageOrUrlHosts: hosts, queryParamNames: [...new Set((results.feed?.queryInfo || []).flatMap(q => q.params))] })
  for (const s of summaries) log('feed_item', s, 800)

  // Save the first example of each apparent item type as its own fixture.
  const seenTypes = new Set()
  feedItems.forEach((it, i) => {
    const typeValue = Object.values(summaries[i].typeFields)[0] ?? 'unknown'
    const key = String(typeValue).replace(/[^a-z0-9_-]/gi, '_').toLowerCase()
    if (seenTypes.has(key)) return
    seenTypes.add(key)
    const file = lib.saveFixture(`feed/item-${key}.json`, stripQueries(it, []))
    console.log(`item type "${typeValue}" saved ${file}`)
  })
  lib.saveFixture('feed/summary.json', { clubId: '<see log>', clubIdVia: found.via, itemCount: feedItems.length, hosts, items: summaries })
  console.log(`\nS5a: clubId found via ${found.via}; feed items: ${feedItems.length}; hosts seen: ${Object.keys(hosts).join(', ') || 'none'}`)
  close()
}

main().catch(err => { console.error(err); process.exit(1) })

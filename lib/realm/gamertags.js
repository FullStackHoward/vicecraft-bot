'use strict'

// XUID -> gamertag lookup for Mode B. Realms `getRealm` returns `name: null`
// for every player (spike S6), so names come from the Xbox profile service
// instead (spike S6b, docs/spike-findings.md). Read-only.
//
// Names are cached in memory and refreshed at most once per `refreshMs`.
// When Xbox can't be reached, the last name the bot saved in `roster_seen`
// is used, and lookups pause for `retryMs` so a 30-second poll doesn't retry
// every time.

const PROFILE_URL = 'https://profile.xboxlive.com/users/batch/profile/settings'
const BATCH_SIZE = 100

function parseProfiles (body) {
  const out = new Map()
  const users = Array.isArray(body?.profileUsers) ? body.profileUsers : []
  for (const u of users) {
    if (u?.id == null) continue
    const settings = Array.isArray(u.settings) ? u.settings : []
    const tag = settings.find(s => s?.id === 'Gamertag')?.value
    if (typeof tag === 'string' && tag.trim()) out.set(String(u.id), tag.trim())
  }
  return out
}

function createGamertagResolver ({
  authflow,
  cachedName = () => null, // xuid -> last saved gamertag, or null
  fetchImpl = globalThis.fetch,
  now = Date.now,
  refreshMs = 24 * 60 * 60 * 1000,
  retryMs = 5 * 60 * 1000,
  timeoutMs = 10_000,
  onError = () => {},
}) {
  const known = new Map() // xuid -> { gamertag, at }
  let pausedUntil = 0

  async function lookup (xuids) {
    const tok = await authflow.getXboxToken('http://xboxlive.com')
    const res = await fetchImpl(PROFILE_URL, {
      method: 'POST',
      headers: {
        Authorization: `XBL3.0 x=${tok.userHash};${tok.XSTSToken}`,
        'x-xbl-contract-version': '2',
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ userIds: xuids, settings: ['Gamertag'] }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) throw new Error(`Xbox profile lookup returned HTTP ${res.status}`)
    return parseProfiles(await res.json())
  }

  // Returns Map<xuid, gamertag> for every XUID a name is known for. Never throws.
  async function resolve (xuids) {
    const wanted = [...new Set((xuids || []).map(String))]
    const t = now()
    const stale = wanted.filter(x => !known.has(x) || t - known.get(x).at >= refreshMs)

    if (stale.length && t >= pausedUntil) {
      try {
        for (let i = 0; i < stale.length; i += BATCH_SIZE) {
          const found = await lookup(stale.slice(i, i + BATCH_SIZE))
          for (const [xuid, gamertag] of found) known.set(xuid, { gamertag, at: now() })
        }
      } catch (err) {
        pausedUntil = now() + retryMs
        onError(err)
      }
    }

    const names = new Map()
    for (const x of wanted) {
      const name = known.get(x)?.gamertag || cachedName(x)
      if (name) names.set(x, name)
    }
    return names
  }

  return { resolve }
}

module.exports = { createGamertagResolver, parseProfiles, PROFILE_URL }

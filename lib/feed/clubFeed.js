'use strict'

// FEED_SOURCE=club-feed: Realm Events from the Realm's Xbox club activity feed.
// Built from spike S5a (docs/spike-findings.md, test/fixtures/feed/):
//
//   GET https://avty.xboxlive.com/clubs/clubId(<clubId>)/activity/feed?numItems=N
//   x-xbl-contract-version: 13, the observer's Xbox token.
//
// Every Realm Event seen was a `TextPost` with `contentType: "System"`, a fixed
// English sentence ending in an event code (NewMember, FirstDiamondFound, ...),
// and one `postContentLocators` entry whose GUID is unique per event.
//
// The item's author is NOT always the player the event is about (the owner
// was credited with another account's NewMember), so no gamertag or XUID is
// attached, and Xbox's sentence is never reposted: the bot writes its own text.
//
// Read only: GET requests, nothing else (acceptance check 5a).

const { FeedAuthError } = require('../core/feed')

const FEED_HOST = 'https://avty.xboxlive.com'
const CONTRACT = '13'
const EVENT_CODE = /\b([A-Z][A-Za-z0-9]{2,60})\s*$/
const EVENT_SENTENCE = /^\s*There was a Realm Event\b/

// The same First*Found code can appear more than once (S5a saw
// FirstMushroomFieldFound twice), so these are worded as a player's own first,
// not the Realm's.
//
// Known codes. Anything else that looks like `First...Found` is a milestone
// with a title built from the code; other unknown codes are milestones too,
// reported once to the staff log so this table can grow.
const EVENTS = {
  NewMember: { kind: 'first_join', text: 'A new player joined the Realm for the first time.' },
  RealmCreated: null, // the Realm's own creation: nothing to announce
  FirstDiamondFound: { kind: 'milestone', milestone: 'First diamond found', text: 'A player found their first diamond! 💎' },
  FirstMushroomFieldFound: { kind: 'milestone', milestone: 'First mushroom field found', text: 'A player found their first mushroom field! 🍄' },
  FirstAbandonedMineshaftFound: { kind: 'milestone', milestone: 'First abandoned mineshaft found', text: 'A player found their first abandoned mineshaft! ⛏️' },
}

const STORY_HINT = 'Open the Story Feed in Minecraft to see who.'

// "FirstAncientCityFound" -> "First ancient city found"
function humanize (code) {
  const words = code.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(' ')
  return words.map((w, i) => (i === 0 ? w : w.toLowerCase())).join(' ')
}

function describeEvent (code) {
  if (Object.prototype.hasOwnProperty.call(EVENTS, code)) return { known: true, event: EVENTS[code] }
  const title = humanize(code)
  const found = /^First(.+)Found$/.exec(code)
  const text = found ? `A player found their first ${humanize(found[1]).toLowerCase()}!` : `Something happened on the Realm: ${title.toLowerCase()}.`
  return { known: false, event: { kind: 'milestone', milestone: title, text } }
}

// One raw activity item -> FeedItem, `null` (skip quietly), or an object with
// kind 'unknown' (the feed pipeline logs it once to staff and skips it).
function mapItem (raw, { onUnknownCode = () => {} } = {}) {
  const shape = {
    activityItemType: raw?.activityItemType ?? null,
    contentType: raw?.contentType ?? null,
    hasUgc: raw?.hasUgc ?? null,
    locatorType: raw?.postContentLocators?.[0]?.locatorType ?? null,
  }
  const locator = raw?.postContentLocators?.[0]?.locatorUri
  const at = Date.parse(raw?.date)
  const id = typeof locator === 'string' && locator ? `club:${locator}` : null

  if (raw?.activityItemType !== 'TextPost' || raw?.contentType !== 'System') {
    // Not a Realm Event as seen in S5a, e.g. a member post. Never guessed at:
    // passed on as unknown so staff see that a new kind exists.
    return { id: id ?? `club:unknown:${raw?.date ?? ''}`, kind: 'unknown', at, raw: shape }
  }
  // A member's Realms Stories post (the S5a rerun): also a System TextPost, but
  // with no locator and the caption instead of the Realm Event sentence. The
  // feed stays on Realm Events only (decided 2026-12-03), so these are skipped
  // quietly instead of being reported to staff after every restart.
  const text = typeof raw.itemText === 'string' ? raw.itemText : ''
  if (!id && !EVENT_SENTENCE.test(text)) return null

  const code = EVENT_CODE.exec(text)?.[1]
  if (!id || !Number.isFinite(at) || !code) return { id: id ?? 'club:unknown', kind: 'unknown', at, raw: shape }

  const { known, event } = describeEvent(code)
  if (!known) onUnknownCode(code)
  if (!event) return null
  return { id, at, kind: event.kind, milestone: event.milestone, text: event.milestone ? `${event.text} ${STORY_HINT}` : event.text, code }
}

function createClubFeedSource ({
  authflow,
  getClubId, // async () => the Realm's clubId (from getRealm)
  fetchImpl = globalThis.fetch,
  numItems = 20,
  timeoutMs = 20_000,
  onUnknownCode = () => {},
}) {
  let clubId = null
  const reported = new Set()

  async function authHeader () {
    const tok = await authflow.getXboxToken('http://xboxlive.com')
    return `XBL3.0 x=${tok.userHash};${tok.XSTSToken}`
  }

  async function fetchSince (cursor) {
    if (!clubId) {
      const id = await getClubId()
      if (id == null || !/^\d{1,20}$/.test(String(id))) throw new Error('the Realm has no Xbox club id')
      clubId = String(id)
    }
    let auth
    try {
      auth = await authHeader()
    } catch (err) {
      throw new FeedAuthError(err.message)
    }
    const url = `${FEED_HOST}/clubs/clubId(${clubId})/activity/feed?numItems=${numItems}`
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { Authorization: auth, 'x-xbl-contract-version': CONTRACT, Accept: 'application/json', 'Accept-Language': 'en-US' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (res.status === 401 || res.status === 403) throw new FeedAuthError(`club feed returned HTTP ${res.status}`)
    if (!res.ok) throw new Error(`club feed returned HTTP ${res.status}`)
    const body = await res.json()
    if (!Array.isArray(body?.activityItems)) throw new Error('club feed response has no activityItems')

    const items = []
    for (const raw of body.activityItems) {
      const item = mapItem(raw, {
        onUnknownCode: code => { if (!reported.has(code)) { reported.add(code); onUnknownCode(code) } },
      })
      if (item) items.push(item)
    }
    // Dedupe is by item id in the database, so no cursor is needed.
    return { items, cursor: cursor ?? null }
  }

  return { fetchSince, authHeader }
}

module.exports = { createClubFeedSource, mapItem, describeEvent, humanize, EVENTS }

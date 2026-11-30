'use strict'

const { sanitizeName: n } = require('../discord/format')

// Realm Feed (Realms Stories) to #minecraft (spec 5.3).
//
// The source is pluggable: `source.fetchSince(cursor)` returns
// { items: FeedItem[], cursor }. Which endpoint backs it is decided by spike
// S5; nothing in this file depends on that answer.
//
//   FeedItem { id, at, kind, text, xuid?, gamertag?, imageUrl?, milestone? }
//
// Rendering and Discord I/O live behind `publisher`, so this file is testable
// with plain objects.

const EVENT_KINDS = new Set(['first_join', 'milestone'])
const MEMBER_KINDS = new Set(['member_post', 'screenshot'])
const ALL_KINDS = new Set([...EVENT_KINDS, ...MEMBER_KINDS])
const EVENTS_PER_MESSAGE = 5
const HOUR = 3600 * 1000

class FeedAuthError extends Error {
  constructor (message) { super(message); this.name = 'FeedAuthError' }
}

function validItem (item) {
  return item != null &&
    typeof item.id === 'string' && item.id.length > 0 && item.id.length <= 200 &&
    ALL_KINDS.has(item.kind) &&
    Number.isFinite(item.at) &&
    (item.text == null || typeof item.text === 'string') &&
    (item.imageUrl == null || typeof item.imageUrl === 'string') &&
    (item.xuid == null || /^\d{1,20}$/.test(String(item.xuid)))
}

function createFeed ({ db, cfg, source, links, membership, publisher, media, staff, now = Date.now }) {
  const { q } = db
  let failures = 0
  let alerted = false
  let paused = false
  let lastPollAt = null
  let lastError = null
  const unknownShapesLogged = new Set()

  function record (item, status, messageId = null) {
    q.feedInsert.run({
      id: item.id,
      kind: ALL_KINDS.has(item.kind) ? item.kind : 'unknown',
      item_at: Number.isFinite(item.at) ? item.at : null,
      posted_at: now(),
      author_xuid: item.xuid == null ? null : String(item.xuid),
      discord_message_id: messageId,
      status,
    })
  }

  function eventsPostedLastHour () {
    return db.raw.prepare(
      "SELECT COUNT(*) AS n FROM feed_items_posted WHERE kind IN ('first_join','milestone') AND status = 'posted' AND posted_at >= ?"
    ).get(now() - HOUR).n
  }

  // 'member' | 'not_member' | 'unknown'
  async function authorStatus (item) {
    if (!cfg.feedMemberPostsRequireLink) return 'member'
    if (item.xuid == null) return 'not_member'
    if (q.isExempt.get(String(item.xuid))) return 'member'
    const link = links.getByXuid(String(item.xuid))
    if (!link) return 'not_member'
    return membership.check(link.discord_id)
  }

  async function handleEvents (items) {
    if (items.length === 0) return
    const room = Math.max(0, cfg.feedMaxEventsPerHour - eventsPostedLastHour())
    const toPost = items.slice(0, room)
    const overflow = items.slice(room)
    for (let i = 0; i < toPost.length; i += EVENTS_PER_MESSAGE) {
      const group = toPost.slice(i, i + EVENTS_PER_MESSAGE)
      const messageId = await publisher.postEvents(group)
      for (const item of group) record(item, 'posted', messageId)
    }
    if (overflow.length > 0) {
      const messageId = await publisher.postEventSummary(overflow.length)
      for (const item of overflow) record(item, 'summarized', messageId)
    }
  }

  async function handleMember (item) {
    const author = await authorStatus(item)
    if (author === 'unknown') return 'retry' // not recorded; tried again next poll
    if (author !== 'member') {
      record(item, 'skipped_unlinked')
      staff.log(`Skipped a Realms Stories ${item.kind === 'screenshot' ? 'screenshot' : 'post'} from unlinked author ${n(item.gamertag || item.xuid || 'unknown')} (${new Date(item.at).toISOString()}).`)
      return 'skipped_unlinked'
    }

    let image = null
    if (item.imageUrl) {
      const res = await media.fetchImage(item.imageUrl, {
        allowlist: cfg.feedImageHostAllowlist,
        authHosts: cfg.feedImageAuthHosts,
        authHeader: cfg.feedImageAuthHosts.length ? await source.authHeader?.() : undefined,
        maxBytes: cfg.feedMaxImageBytes,
      })
      if (res.ok) image = res
      else staff.log(`Skipped an image from ${n(item.gamertag || item.xuid)}: ${res.reason}`)
    }
    const hasText = typeof item.text === 'string' && item.text.trim() !== ''
    if (!image && !hasText) {
      record(item, 'skipped_media')
      return 'skipped_media'
    }

    if (cfg.feedReviewMemberPosts) {
      const messageId = await publisher.postForReview(item, image)
      record(item, 'pending_review', messageId)
      return 'pending_review'
    }
    const messageId = await publisher.postMember(item, image)
    record(item, 'posted', messageId)
    return 'posted'
  }

  async function processItems (items) {
    const fresh = []
    for (const item of items) {
      if (!validItem(item)) {
        const key = item && typeof item.id === 'string' ? item.id : JSON.stringify(item ?? null).slice(0, 80)
        if (!unknownShapesLogged.has(key)) {
          unknownShapesLogged.add(key)
          staff.log(`Feed item with an unexpected shape was skipped: \`${JSON.stringify(item?.raw ?? item ?? null).slice(0, 900).replace(/`/g, "'")}\``)
        }
        continue
      }
      if (q.feedSeen.get(item.id)) continue
      fresh.push(item)
    }
    fresh.sort((a, b) => a.at - b.at)

    const enabled = new Set(cfg.feedKinds)
    let events = []
    const flushEvents = async () => { await handleEvents(events); events = [] }
    const counts = { posted: 0, skipped: 0 }
    for (const item of fresh) {
      if (!enabled.has(item.kind)) { record(item, 'skipped_kind'); counts.skipped++; continue }
      if (EVENT_KINDS.has(item.kind)) { events.push(item); continue }
      await flushEvents() // keep posts in time order around events
      const r = await handleMember(item)
      if (r === 'posted' || r === 'pending_review') counts.posted++
      else counts.skipped++
    }
    await flushEvents()
    return counts
  }

  // One poll. Returns the delay in ms before the next one.
  async function pollOnce () {
    if (paused) return cfg.feedPollSeconds * 1000
    lastPollAt = now()
    let result
    try {
      result = await source.fetchSince(db.getFeedState('cursor'))
    } catch (err) {
      lastError = err.message
      if (err instanceof FeedAuthError || err.name === 'FeedAuthError') {
        paused = true
        staff.alert(`Realm Feed sign-in was rejected (${err.message}). Feed polling is paused until the token is refreshed and the bot restarts.`)
        return cfg.feedPollSeconds * 1000
      }
      failures++
      if (failures >= cfg.feedAlertAfterFailures && !alerted) {
        alerted = true
        staff.alert(`Realm Feed polling failed ${failures} times in a row. Last error: ${err.message}`)
      }
      return backoff()
    }
    failures = 0
    alerted = false
    lastError = null
    const items = Array.isArray(result?.items) ? result.items : []

    if (db.getFeedState('baseline_done') == null) {
      // First successful poll: remember everything, post nothing (or the
      // last FEED_BACKFILL_COUNT items).
      const valid = items.filter(validItem).sort((a, b) => a.at - b.at)
      const backfill = cfg.feedBackfillCount > 0 ? valid.slice(-cfg.feedBackfillCount) : []
      const backfillIds = new Set(backfill.map(i => i.id))
      for (const item of valid) if (!backfillIds.has(item.id)) record(item, 'baseline')
      db.setFeedState('baseline_done', now())
      if (backfill.length) await processItems(backfill)
    } else {
      await processItems(items)
    }
    if (result?.cursor != null) db.setFeedState('cursor', result.cursor)
    db.setFeedState('last_success_at', now())
    return cfg.feedPollSeconds * 1000
  }

  function backoff () {
    const base = cfg.feedPollSeconds * 1000
    return Math.min(base * 2 ** Math.min(failures, 6), 15 * 60 * 1000)
  }

  let timer = null
  let stopped = false
  function start ({ timers = { setTimeout, clearTimeout } } = {}) {
    stopped = false
    const loop = async () => {
      let delay
      try { delay = await pollOnce() } catch (err) {
        staff.alert(`Feed poller error: ${err.message}`)
        delay = backoff()
      }
      if (stopped) return
      const jitter = Math.floor(Math.random() * Math.min(10_000, delay * 0.2))
      timer = timers.setTimeout(loop, delay + jitter)
      timer?.unref?.()
    }
    timer = timers.setTimeout(loop, 5_000)
    timer?.unref?.()
  }
  function stop () { stopped = true; if (timer) clearTimeout(timer) }

  function status () {
    return {
      paused,
      failures,
      lastPollAt,
      lastError,
      lastSuccessAt: Number(db.getFeedState('last_success_at')) || null,
      cursor: db.getFeedState('cursor'),
      baselineDone: db.getFeedState('baseline_done') != null,
      kinds: cfg.feedKinds,
      skippedUnlinked: q.feedCountStatus.get('skipped_unlinked').n,
      pendingReview: q.feedCountStatus.get('pending_review').n,
    }
  }

  return { pollOnce, processItems, start, stop, status }
}

module.exports = { createFeed, FeedAuthError, validItem, EVENT_KINDS, MEMBER_KINDS }

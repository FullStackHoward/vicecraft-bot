'use strict'

// Bot config: values managed in Django admin, read from the Vicers API.
// Moved from the Vice Verify Bot (lib/remote-config).
//
// GET https://api.vicers.net/api/bot-config/?community=vicegamers with the
// shared X-Bot-Secret header, shortly after boot and then every 10 minutes.
// The last good body is kept in the database, so a restart during an API
// outage still runs on it. After every refresh, good or bad, the registered
// consumers run, so each feature acts on whatever is current. The Realm post
// is the only consumer.
//
// An outage is never an empty config: get() returns the last good copy,
// flagged stale, or null when there has never been one. A refusal (401, 403)
// counts as an outage too. Staff are told once the API has been unreachable
// for an hour, and at most every 6 hours after that.
//
// Response contract: changes are additive. Unknown keys are ignored, and a
// missing or null section means "no config for that feature".

const API_URL = 'https://api.vicers.net/api/bot-config/'
const COMMUNITY = 'vicegamers'
const CACHE_KEY = 'bot_config_cache'

const HOUR_MS = 60 * 60 * 1000
const REFRESH_MS = 10 * 60 * 1000
const START_DELAY_MS = 30 * 1000
// Long enough for a cold Gunicorn worker, short enough that a dead API cannot
// stall the poller into overlapping with itself.
const TIMEOUT_MS = 15_000
// The real body is a few hundred bytes. Anything enormous is not our API.
const MAX_BODY_CHARS = 1024 * 1024
const ALERT_AFTER_MS = HOUR_MS
const ALERT_EVERY_MS = 6 * HOUR_MS

// Pure: maps what the API said onto ok / unavailable.
function interpretResponse (statusCode, text, community = COMMUNITY) {
  if (!(statusCode >= 200 && statusCode < 300)) return { status: 'unavailable', reason: `the API answered ${statusCode}` }
  if (text.length > MAX_BODY_CHARS) return { status: 'unavailable', reason: 'the API response was too large' }
  let body
  try {
    body = JSON.parse(text)
  } catch {
    return { status: 'unavailable', reason: 'the API returned a body that is not JSON' }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { status: 'unavailable', reason: 'the API returned an unexpected body' }
  if (body.community !== community) return { status: 'unavailable', reason: `the API answered for "${body.community}", not "${community}"` }
  return { status: 'ok', body }
}

// Never throws.
async function fetchBotConfig ({ secret, fetchImpl = fetch, url = API_URL, community = COMMUNITY, timeoutMs = TIMEOUT_MS }) {
  if (!secret) return { status: 'unavailable', reason: 'BOT_API_SECRET is not set' }
  try {
    const res = await fetchImpl(`${url}?community=${encodeURIComponent(community)}`, {
      method: 'GET',
      headers: { 'X-Bot-Secret': secret, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    })
    return interpretResponse(res.status, await res.text(), community)
  } catch (err) {
    return { status: 'unavailable', reason: `could not reach the API: ${err.message}` }
  }
}

function createBotConfig ({
  db,
  secret,
  staff,
  fetchConfig = () => fetchBotConfig({ secret }),
  now = Date.now,
  timers = { setTimeout, clearTimeout, setInterval, clearInterval },
  logger = console,
}) {
  const consumers = []
  let fresh = false // a body read back from the database is stale until this process fetches one
  let firstFailureAt = null
  let lastAlertAt = 0
  let alerted = false
  let running = false
  let startTimer = null
  let everyTimer = null

  function readCache () {
    try {
      const parsed = JSON.parse(db.getState(CACHE_KEY) ?? 'null')
      return parsed && parsed.body && typeof parsed.body === 'object' ? parsed : null
    } catch {
      return null
    }
  }

  // { config, fetchedAt, stale }. config is null when there has never been a good copy.
  function get () {
    const cached = readCache()
    return { config: cached?.body ?? null, fetchedAt: cached?.fetchedAt ?? null, stale: !fresh }
  }

  function onRefresh (fn) { consumers.push(fn) }

  function recordFailure (reason, at) {
    fresh = false
    if (firstFailureAt === null) firstFailureAt = at
    const hasCopy = Boolean(readCache())
    logger.warn(`[botconfig] unavailable (${reason}). ${hasCopy ? 'Using the last good copy.' : 'No good copy yet, so the Realm post stays idle.'}`)

    if (at - firstFailureAt < ALERT_AFTER_MS) return
    if (lastAlertAt && at - lastAlertAt < ALERT_EVERY_MS) return
    lastAlertAt = at
    alerted = true
    const hours = Math.floor((at - firstFailureAt) / HOUR_MS)
    staff.alert(`Bot Config: api.vicers.net has been unreachable for over ${hours} hour${hours === 1 ? '' : 's'} (${reason}). Changes made in Django admin are not reaching Discord. ${hasCopy ? 'The Realm post runs on the last good copy.' : 'There is no saved copy, so the Realm post is idle.'} Repeats at most every 6 hours.`)
  }

  function recordSuccess (body, at) {
    db.setState(CACHE_KEY, JSON.stringify({ body, fetchedAt: at }))
    fresh = true
    firstFailureAt = null
    lastAlertAt = 0
    if (alerted) {
      alerted = false
      staff.log('Bot Config: api.vicers.net is reachable again. Django admin changes reach Discord within about 10 minutes.')
    }
  }

  // One pass: fetch, then run the consumers. Never throws.
  async function refresh () {
    if (running) return
    running = true
    try {
      let result
      try {
        result = await fetchConfig()
      } catch (err) {
        result = { status: 'unavailable', reason: err.message }
      }
      if (result?.status === 'ok') recordSuccess(result.body, now())
      else recordFailure(result?.reason || 'unknown error', now())

      for (const fn of consumers) {
        try {
          await fn()
        } catch (err) {
          logger.error('[botconfig] consumer failed:', err)
        }
      }
    } finally {
      running = false
    }
  }

  function start () {
    stop()
    startTimer = timers.setTimeout(() => {
      startTimer = null
      refresh().catch(() => {})
      everyTimer = timers.setInterval(() => { refresh().catch(() => {}) }, REFRESH_MS)
      everyTimer?.unref?.()
    }, START_DELAY_MS)
    startTimer?.unref?.()
  }

  function stop () {
    if (startTimer) timers.clearTimeout(startTimer)
    if (everyTimer) timers.clearInterval(everyTimer)
    startTimer = everyTimer = null
  }

  return { get, onRefresh, refresh, start, stop }
}

module.exports = {
  API_URL,
  COMMUNITY,
  CACHE_KEY,
  REFRESH_MS,
  ALERT_AFTER_MS,
  ALERT_EVERY_MS,
  interpretResponse,
  fetchBotConfig,
  createBotConfig,
}

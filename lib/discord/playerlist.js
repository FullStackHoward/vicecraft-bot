'use strict'

// Live player list: one message in PLAYERLIST_CHANNEL_ID that is edited in
// place whenever someone joins or leaves. The message id is kept in the
// database so a restart edits the same message. If the message was deleted,
// a new one is posted. Join times use Discord relative timestamps, which
// Discord keeps current on its own, so there is no need to edit every minute.
//
// Like the Realm post, the list is pinned and resurfaced once a day: in the
// same window (REALM_POST_HOUR, REALM_POST_TZ, 18:00 Eastern by default), a
// fresh copy is posted at the bottom of the channel and pinned, and the old one
// is deleted. If the list is already the newest message, it is only edited.
// The bot deletes its own "pinned a message" notices, as the Realm post does.
// It only ever deletes its own messages (lib/discord/pins.js).

const { sanitizeName, NO_MENTIONS } = require('./format')
const pins = require('./pins')
const { isRepostDue, localIsoDate } = require('../realmPost/decide')

const COLOR = 0x5aa83c
const COLOR_DOWN = 0x8a8f98
const DEBOUNCE_MS = 5_000
const SELF_HEAL_MS = 10 * 60 * 1000
const MAX_LINES = 40
const STATE_KEY = 'playerlist_message_id'
const DAY_KEY = 'playerlist_last_repost_day'

function render ({ players, connected, now }) {
  const embed = { color: connected ? COLOR : COLOR_DOWN, timestamp: new Date(now).toISOString(), footer: { text: 'Updated' } }
  if (!connected) {
    embed.title = 'ViceCraft Realm'
    embed.description = 'The bot cannot see the Realm right now.'
    return { content: '', embeds: [embed], allowedMentions: NO_MENTIONS }
  }
  embed.title = players.length === 1 ? '1 player on the Realm' : `${players.length} players on the Realm`
  if (players.length === 0) {
    embed.description = 'Nobody is on right now.'
  } else {
    const lines = players.slice(0, MAX_LINES).map(p => `• ${sanitizeName(p.gamertag || 'Unknown', 32)} · joined <t:${Math.floor(p.joinedAt / 1000)}:R>`)
    if (players.length > MAX_LINES) lines.push(`…and ${players.length - MAX_LINES} more`)
    embed.description = lines.join('\n')
  }
  return { content: '', embeds: [embed], allowedMentions: NO_MENTIONS }
}

function createPlayerList ({
  db, getChannel, roster, isConnected, staff,
  botUserId = () => null,
  postHour = 18,
  tz = 'America/New_York',
  now = Date.now,
  timers = { setTimeout, clearTimeout },
  logger = console,
}) {
  let debounce = null
  let healTimer = null
  let running = false // an update is in flight
  let dirty = false // another change arrived while it was in flight
  let stopped = true
  let pinAlerted = false // one staff alert per run for a list that cannot be pinned

  async function update () {
    if (running) { dirty = true; return }
    running = true
    try {
      do {
        dirty = false
        await push()
      } while (dirty && !stopped)
    } finally {
      running = false
    }
  }

  // A pin failure never fails the update: an unpinned list still updates.
  async function ensurePinned (channel, message) {
    if (!message || message.pinned) return
    try {
      await message.pin('ViceCraft live player list')
    } catch (err) {
      logger.warn('[playerlist] pin failed:', err.message)
      if (!pinAlerted) {
        pinAlerted = true
        staff.alert(`Live player list: the list in <#${channel.id}> could not be pinned (${err.message}). It still updates. The bot needs Manage Messages in that channel.`)
      }
      return
    }
    pinAlerted = false
    await sweepPinNotices(channel).catch(err => logger.warn('[playerlist] pin notice sweep failed:', err.message))
  }

  function sweepPinNotices (channel) {
    return pins.sweepPinNotices(channel, botUserId(), {
      onDeleteError: err => logger.warn('[playerlist] could not delete a pin notice:', err.message),
    })
  }

  // Posts a fresh list, pins it and, when it replaces one, deletes the old copy.
  async function post (channel, payload, replaces = null) {
    let msg
    try {
      msg = await channel.send(payload)
    } catch (err) {
      staff.alert(`Live player list: posting the message failed (${err.message}).`)
      return
    }
    db.setState(STATE_KEY, msg.id)
    if (replaces) db.setState(DAY_KEY, localIsoDate(now(), tz))
    await ensurePinned(channel, msg)
    if (replaces && replaces !== msg.id) await pins.deleteOwnMessage(channel, replaces, botUserId(), { logger, label: '[playerlist]' })
  }

  async function push () {
    const at = now()
    const payload = render({ players: roster.list(), connected: isConnected(), now: at })
    let channel
    try {
      channel = await getChannel()
    } catch (err) {
      staff.alert(`Live player list: cannot use the channel (${err.message}).`)
      return
    }
    const id = db.getState(STATE_KEY)

    // The daily resurface. If the newest message can't be read, the list is
    // posted again anyway: being seen matters more than saving one message.
    if (id && isRepostDue(db.getState(DAY_KEY), at, postHour, tz)) {
      const newest = await sweepPinNotices(channel).catch(err => {
        logger.warn('[playerlist] could not read the newest messages:', err.message)
        return null
      })
      if (newest !== id) {
        await post(channel, payload, id)
        return
      }
      db.setState(DAY_KEY, localIsoDate(at, tz))
    }

    if (id) {
      try {
        const msg = await channel.messages.edit(id, payload)
        await ensurePinned(channel, msg)
        return
      } catch (err) {
        if (err?.code !== pins.UNKNOWN_MESSAGE) {
          staff.alert(`Live player list: editing the message failed (${err.message}).`)
          return
        }
        // Deleted: fall through and post a fresh one.
      }
    }
    await post(channel, payload)
  }

  // Coalesces bursts (a baseline, several joins at once) into one edit.
  function changed () {
    if (stopped) return
    if (debounce) return
    debounce = timers.setTimeout(() => { debounce = null; update().catch(() => {}) }, DEBOUNCE_MS)
    debounce?.unref?.()
  }

  function heal () {
    if (stopped) return
    update().catch(() => {})
    healTimer = timers.setTimeout(heal, SELF_HEAL_MS)
    healTimer?.unref?.()
  }

  function start () {
    stopped = false
    changed()
    healTimer = timers.setTimeout(heal, SELF_HEAL_MS)
    healTimer?.unref?.()
  }

  function stop () {
    stopped = true
    if (debounce) timers.clearTimeout(debounce)
    if (healTimer) timers.clearTimeout(healTimer)
    debounce = healTimer = null
  }

  return { start, stop, changed, update }
}

module.exports = { createPlayerList, render }

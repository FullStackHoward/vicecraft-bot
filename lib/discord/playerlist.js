'use strict'

// Live player list: one message in PLAYERLIST_CHANNEL_ID that is edited in
// place whenever someone joins or leaves. The message id is kept in the
// database so a restart edits the same message. If the message was deleted,
// a new one is posted. Join times use Discord relative timestamps, which
// Discord keeps current on its own, so there is no need to edit every minute.

const { sanitizeName, NO_MENTIONS } = require('./format')

const COLOR = 0x5aa83c
const COLOR_DOWN = 0x8a8f98
const DEBOUNCE_MS = 5_000
const SELF_HEAL_MS = 10 * 60 * 1000
const UNKNOWN_MESSAGE = 10008
const MAX_LINES = 40
const STATE_KEY = 'playerlist_message_id'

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

function createPlayerList ({ db, getChannel, roster, isConnected, staff, now = Date.now, timers = { setTimeout, clearTimeout } }) {
  let debounce = null
  let healTimer = null
  let running = false // an update is in flight
  let dirty = false // another change arrived while it was in flight
  let stopped = true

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

  async function push () {
    const payload = render({ players: roster.list(), connected: isConnected(), now: now() })
    let channel
    try {
      channel = await getChannel()
    } catch (err) {
      staff.alert(`Live player list: cannot use the channel (${err.message}).`)
      return
    }
    const id = db.getState(STATE_KEY)
    if (id) {
      try {
        await channel.messages.edit(id, payload)
        return
      } catch (err) {
        if (err?.code !== UNKNOWN_MESSAGE) {
          staff.alert(`Live player list: editing the message failed (${err.message}).`)
          return
        }
        // Deleted: fall through and post a fresh one.
      }
    }
    try {
      const msg = await channel.send(payload)
      db.setState(STATE_KEY, msg.id)
    } catch (err) {
      staff.alert(`Live player list: posting the message failed (${err.message}).`)
    }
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

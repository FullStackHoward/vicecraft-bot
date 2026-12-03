'use strict'

// Realm post: one "how to join our Realm" message in the channel set in Django
// admin, pinned, edited in place while it is current, and posted again at the
// bottom of the channel once a day (18:00 Eastern by default). Moved from the
// Vice Verify Bot (lib/minecraft).
//
// The channel id, invite link and dead link switch come from lib/botConfig.js.
// Each bot config refresh (about every 10 minutes) runs one pass here, so an
// admin change reaches Discord with no restart. An API outage keeps acting on
// the last good copy; with none, nothing happens. What has been posted where is
// kept in the database (bot_state 'realm_post').
//
// Every pin makes Discord post a "pinned a message" notice. The bot deletes its
// own notices in the post's channel right after pinning, and before the daily
// "is the post already the newest message" check. That avoids listening to
// messages, so the bot keeps the Guilds intent only.
//
// Hard rule: this deletes only messages the bot wrote (its previous posts and
// its own pin notices). Never member messages, never staff pins.

const { MessageType } = require('discord.js')
const copy = require('../realmPost/copy')
const decide = require('../realmPost/decide')

const STATE_KEY = 'realm_post'
const HOUR_MS = 60 * 60 * 1000
const UNKNOWN_CHANNEL = 10003
const UNKNOWN_MESSAGE = 10008
const IGNORABLE_DELETE_CODES = new Set([UNKNOWN_CHANNEL, UNKNOWN_MESSAGE])
// How far back to look for the bot's own pin notice.
const SWEEP_LIMIT = 5

function blankState () {
  return { channelId: null, messageId: null, contentHash: null, inviteUrl: null, lastRepostDay: null, checkedAt: null }
}

function createRealmPost ({ db, botConfig, getChannel, botUserId, staff, guildId, postHour, tz, now = Date.now, logger = console }) {
  const lastAlertAt = new Map()
  let running = false

  // One staff alert per kind of problem per hour, so a missing permission or a
  // bad admin entry cannot flood the log channel. The console gets every one.
  function throttledAlert (key, text) {
    logger.warn('[realmpost]', text)
    const at = now()
    if (at - (lastAlertAt.get(key) || 0) < HOUR_MS) return
    lastAlertAt.set(key, at)
    staff.alert(text)
  }

  function load () {
    try {
      return { ...blankState(), ...(JSON.parse(db.getState(STATE_KEY) ?? 'null') || {}) }
    } catch {
      return blankState()
    }
  }

  function save (patch) {
    db.setState(STATE_KEY, JSON.stringify({ ...load(), ...patch }))
  }

  // The bot config section, validated and resolved against the last good values.
  function readCurrent () {
    const { config } = botConfig.get()
    const section = config?.minecraft ?? null
    const saved = load()
    const derived = decide.deriveState(section, decide.validateSection(section), { channelId: saved.channelId, inviteUrl: saved.inviteUrl })
    return { derived, saved }
  }

  // A text channel in the Vice Gamers server, or null.
  async function resolveChannel (channelId) {
    if (!channelId) return null
    const channel = await Promise.resolve().then(() => getChannel(channelId)).catch(() => null)
    if (channel && channel.isTextBased?.() && channel.guildId === guildId) return channel
    return null
  }

  // The saved post, or false when Discord says it is gone. Any other failure
  // throws and ends the pass, so an outage is never read as "deleted".
  async function fetchSavedPost (channel, messageId) {
    try {
      return await channel.messages.fetch({ message: messageId, force: true })
    } catch (err) {
      if (err?.code === UNKNOWN_MESSAGE) return false
      throw err
    }
  }

  // Best effort, and only ever a message this bot wrote.
  async function deleteOwnPost (channel, messageId) {
    if (!channel || !messageId) return
    try {
      const message = await channel.messages.fetch({ message: messageId, force: true })
      if (!message.author?.id || message.author.id !== botUserId()) {
        logger.error(`[realmpost] refusing to delete message ${messageId}, which the bot did not write`)
        return
      }
      await message.delete()
    } catch (err) {
      if (IGNORABLE_DELETE_CODES.has(err?.code)) return
      logger.error(`[realmpost] could not delete the old post ${messageId}:`, err.message)
    }
  }

  // Deletes the bot's own "pinned a message" notices among the newest few
  // messages, and returns the id of the newest message left.
  async function sweepPinNotices (channel) {
    const recent = await channel.messages.fetch({ limit: SWEEP_LIMIT, cache: false })
    const me = botUserId()
    let newest = null
    for (const message of recent.values()) {
      if (me && message.type === MessageType.ChannelPinnedMessage && message.author?.id === me) {
        await message.delete().catch(err => {
          if (!IGNORABLE_DELETE_CODES.has(err?.code)) throttledAlert('notice', `Realm Post: could not delete the bot's pin notice in <#${channel.id}> (${err.message}).`)
        })
        continue
      }
      newest ??= message.id
    }
    return newest
  }

  // A pin failure never fails the post: an unpinned post is still a post.
  async function ensurePinned (channel, message) {
    if (!message || message.pinned) return
    try {
      await message.pin('ViceCraft Realm post')
    } catch (err) {
      throttledAlert('pin', `Realm Post: the post in <#${channel.id}> could not be pinned (${err.message}). It is still posted and still updating. The bot needs Manage Messages in that channel.`)
      return
    }
    await sweepPinNotices(channel).catch(err => logger.warn('[realmpost] pin notice sweep failed:', err.message))
  }

  // One pass. Never throws.
  async function pass () {
    if (running) return
    running = true
    try {
      const { derived, saved } = readCurrent()

      if (derived.invalid.length > 0) {
        throttledAlert(`invalid:${derived.invalid.join(',')}`, `Realm Post: the Minecraft Realm settings in Django admin have an invalid ${derived.invalid.join(' and ')}. The post keeps using the last good value until it is fixed. The channel id is 17 to 20 digits; the invite link starts with https:// and has no spaces.`)
      }
      if (!decide.ACTING_STATES.has(derived.state)) return

      const channel = await resolveChannel(derived.channelId)
      if (!channel) {
        throttledAlert(`channel:${derived.channelId}`, `Realm Post: channel ${derived.channelId} from Django admin is not a text channel in Vice Gamers, or the bot cannot see it. Nothing was posted.`)
        return
      }

      const payload = copy.buildPost({ variant: derived.state, inviteUrl: derived.inviteUrl })
      const hash = copy.contentHash(payload.content)
      const at = now()

      let message
      let messageExists
      if (saved.messageId && saved.channelId === channel.id) {
        message = await fetchSavedPost(channel, saved.messageId)
        messageExists = Boolean(message)
      }

      let isNewest
      if (message && decide.isRepostDue(saved.lastRepostDay, at, postHour, tz)) {
        isNewest = (await sweepPinNotices(channel)) === message.id
      }

      const decision = decide.decideAction({ derived, saved, contentHash: hash, messageExists, isNewest, nowMs: at, postHour, tz })
      const today = decide.localIsoDate(at, tz)
      const postFields = { contentHash: hash, ...(derived.state === 'link' ? { inviteUrl: derived.inviteUrl } : {}), checkedAt: at }

      switch (decision.action) {
        case 'post': {
          const sent = await channel.send(payload)
          save({ channelId: channel.id, messageId: sent.id, ...postFields })
          await ensurePinned(channel, sent)
          if (decision.reason === 'deleted') staff.log(`Realm Post: the post in <#${channel.id}> had been deleted, so a new one was posted and pinned.`)
          else logger.log('[realmpost] posted')
          break
        }

        case 'move': {
          // Post first and delete second, so a failure leaves a post up somewhere.
          const sent = await channel.send(payload)
          const old = { channelId: saved.channelId, messageId: saved.messageId }
          save({ channelId: channel.id, messageId: sent.id, ...postFields })
          await ensurePinned(channel, sent)
          await deleteOwnPost(await resolveChannel(old.channelId), old.messageId)
          staff.log(`Realm Post: the channel changed in Django admin. The post is now in <#${channel.id}>${old.channelId ? `, and the old one in <#${old.channelId}> was removed` : ''}.`)
          break
        }

        case 'repost': {
          const sent = await channel.send(payload)
          const previousId = saved.messageId
          save({ channelId: channel.id, messageId: sent.id, lastRepostDay: today, ...postFields })
          // Pinned before the old one is removed. Deleting a pinned message takes
          // it out of the pins, so there is never a need to unpin and never two pinned.
          await ensurePinned(channel, sent)
          if (previousId && previousId !== sent.id) await deleteOwnPost(channel, previousId)
          logger.log('[realmpost] resurfaced')
          break
        }

        case 'edit': {
          await message.edit(payload)
          save({ ...postFields, ...(decision.markDay ? { lastRepostDay: today } : {}) })
          await ensurePinned(channel, message)
          logger.log('[realmpost] updated')
          break
        }

        case 'keep': {
          save({ checkedAt: at, ...(decision.markDay ? { lastRepostDay: today } : {}) })
          await ensurePinned(channel, message)
          break
        }

        default:
          break
      }
    } catch (err) {
      logger.error('[realmpost] pass failed:', err)
      throttledAlert('pass', `Realm Post: the post could not be checked or updated (${err.message}). Any existing post is untouched; the next try is in about 10 minutes.`)
    } finally {
      running = false
    }
  }

  return { pass, readCurrent, state: load }
}

module.exports = { createRealmPost, STATE_KEY }

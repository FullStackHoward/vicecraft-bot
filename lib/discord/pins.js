'use strict'

// Shared by the Realm post and the live player list, the two pinned messages
// that are resurfaced once a day.
//
// Hard rule: these delete only messages the bot wrote (its previous copy of a
// post and its own "pinned a message" notices). Never member messages, never
// staff pins.

const { MessageType } = require('discord.js')

const UNKNOWN_CHANNEL = 10003
const UNKNOWN_MESSAGE = 10008
const IGNORABLE_DELETE_CODES = new Set([UNKNOWN_CHANNEL, UNKNOWN_MESSAGE])
// How far back to look for the bot's own pin notice.
const SWEEP_LIMIT = 5

// Deletes the bot's own "pinned a message" notices among the newest few
// messages, and returns the id of the newest message left (null if none).
// Throws when the messages cannot be read.
async function sweepPinNotices (channel, botId, { onDeleteError = () => {} } = {}) {
  const recent = await channel.messages.fetch({ limit: SWEEP_LIMIT, cache: false })
  let newest = null
  for (const message of recent.values()) {
    if (botId && message.type === MessageType.ChannelPinnedMessage && message.author?.id === botId) {
      await message.delete().catch(err => {
        if (!IGNORABLE_DELETE_CODES.has(err?.code)) onDeleteError(err)
      })
      continue
    }
    newest ??= message.id
  }
  return newest
}

// Best effort, and only ever a message this bot wrote. Never throws.
async function deleteOwnMessage (channel, messageId, botId, { logger = console, label = '[pins]' } = {}) {
  if (!channel || !messageId) return
  try {
    const message = await channel.messages.fetch({ message: messageId, force: true })
    if (!message.author?.id || message.author.id !== botId) {
      logger.error(`${label} refusing to delete message ${messageId}, which the bot did not write`)
      return
    }
    await message.delete()
  } catch (err) {
    if (IGNORABLE_DELETE_CODES.has(err?.code)) return
    logger.error(`${label} could not delete the old message ${messageId}:`, err.message)
  }
}

module.exports = { sweepPinNotices, deleteOwnMessage, IGNORABLE_DELETE_CODES, UNKNOWN_CHANNEL, UNKNOWN_MESSAGE }

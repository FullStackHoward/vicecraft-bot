'use strict'

// Private staff log channel (spec 9 "Staff alerts"). Callers sanitize any
// Minecraft-origin text before passing it in; mentions never ping because
// every send carries NO_MENTIONS.

const { NO_MENTIONS } = require('./format')

const ALERT_DEDUPE_MS = 10 * 60 * 1000

function createStaffLog ({ getChannel, now = Date.now, logger = console }) {
  const recentAlerts = new Map()
  const backlog = []

  async function send (content) {
    const text = content.length > 1900 ? content.slice(0, 1900) + '…' : content
    const channel = await getChannel().catch(() => null)
    if (!channel) {
      backlog.push(text)
      if (backlog.length > 50) backlog.shift()
      logger.warn('[staff]', text)
      return
    }
    while (backlog.length) {
      const old = backlog.shift()
      await channel.send({ content: old, allowedMentions: NO_MENTIONS }).catch(() => {})
    }
    await channel.send({ content: text, allowedMentions: NO_MENTIONS }).catch(err => logger.error('[staff] send failed:', err.message))
  }

  function log (text) {
    logger.log('[staff]', text)
    send(text).catch(() => {})
  }

  // Same alert text is sent at most once per 10 minutes.
  function alert (text) {
    const at = now()
    const last = recentAlerts.get(text)
    if (last && at - last < ALERT_DEDUPE_MS) return
    recentAlerts.set(text, at)
    for (const [k, t] of recentAlerts) if (at - t > ALERT_DEDUPE_MS) recentAlerts.delete(k)
    logger.warn('[alert]', text)
    send(`:warning: ${text}`).catch(() => {})
  }

  async function sendRaw (payload) {
    const channel = await getChannel()
    return channel.send({ ...payload, allowedMentions: NO_MENTIONS })
  }

  return { log, alert, sendRaw }
}

module.exports = { createStaffLog }

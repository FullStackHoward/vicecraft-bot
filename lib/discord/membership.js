'use strict'

// "Is this Discord user in any of our servers?" (spec 5.2 rule 3).
// Returns 'member', 'not_member', or 'unknown'. 'unknown' means the check
// could not be completed, and callers fail OPEN on it: a Discord outage must
// not remove legitimate members.

const UNKNOWN_MEMBER = 10007
const UNKNOWN_USER = 10013

function createMembership ({ client, guildIds, timeoutMs = 5000 }) {
  async function inGuild (guildId, userId) {
    const guild = client.guilds.cache.get(guildId)
    if (!guild) throw new Error(`bot is not in guild ${guildId}`)
    if (guild.members.cache.has(userId)) return true
    try {
      await Promise.race([
        guild.members.fetch({ user: userId, force: true }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('membership check timed out')), timeoutMs).unref()),
      ])
      return true
    } catch (err) {
      if (err?.code === UNKNOWN_MEMBER || err?.code === UNKNOWN_USER) return false
      throw err
    }
  }

  async function check (discordId) {
    let failed = false
    for (const guildId of guildIds) {
      try {
        if (await inGuild(guildId, String(discordId))) return 'member'
      } catch {
        failed = true
      }
    }
    return failed ? 'unknown' : 'not_member'
  }

  return { check }
}

module.exports = { createMembership }

'use strict'

// /mc slash commands and buttons (spec section 6). Registered per guild at
// boot. Staff = Manage Server permission or a role in STAFF_ROLE_IDS.

const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js')
const { sanitizeName, NO_MENTIONS } = require('./format')

const STAFF_SUBCOMMANDS = new Set(['status', 'feed'])

function buildCommands () {
  return [
    new SlashCommandBuilder()
      .setName('mc')
      .setDescription('ViceCraft Realm')
      .setDMPermission(false)
      .addSubcommand(s => s.setName('online').setDescription('Who is on the Realm right now'))
      .addSubcommand(s => s.setName('status').setDescription('Staff: bot status'))
      .addSubcommand(s => s.setName('feed').setDescription('Staff: Realm Feed poller status')),
  ].map(c => c.toJSON())
}

function ts (ms) { return ms ? `<t:${Math.floor(ms / 1000)}:R>` : 'never' }

function createCommandHandler (deps) {
  const { cfg, db, roster, feed, feedPublisher, realm, staff, mode } = deps

  function isStaff (interaction) {
    const m = interaction.member
    if (!m) return false
    if (interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return true
    const roles = m.roles?.cache ? [...m.roles.cache.keys()] : (m.roles ?? [])
    return roles.some(r => cfg.staffRoleIds.includes(r))
  }

  const reply = (i, content, extra = {}) =>
    i.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: NO_MENTIONS, ...extra })

  const handlers = {
    async online (i) {
      const list = roster.list()
      if (!realm.connected()) return reply(i, 'The bot cannot see the Realm right now.')
      if (!list.length) return reply(i, 'Nobody is on the Realm right now.')
      return reply(i, `${list.length} on the Realm: ${list.map(p => sanitizeName(p.gamertag, 32)).join(', ')}`)
    },

    async status (i) {
      return reply(i, [
        `Mode: **${mode === 'rest' ? 'B (REST polling)' : 'A (observer)'}**, Realm ${realm.connected() ? 'connected' : '**not connected**'} since ${ts(realm.connectedAt())}`,
        `Uptime: ${ts(Date.now() - process.uptime() * 1000)} · roster: ${roster.size}`,
        `Database: ${db.healthy() ? 'ok' : '**unavailable**'} · feed: ${feed ? 'on' : 'off'}`,
      ].join('\n'))
    },

    async feed (i) {
      if (!feed) return reply(i, 'The Realm Feed is off (FEED_SOURCE is empty).')
      const s = feed.status()
      return reply(i, [
        `Feed: ${s.paused ? '**paused (auth)**' : 'running'} · kinds: ${s.kinds.join(', ')}`,
        `Last poll ${ts(s.lastPollAt)} · last success ${ts(s.lastSuccessAt)} · failures in a row: ${s.failures}`,
        `Cursor: ${s.cursor ? `\`${String(s.cursor).slice(0, 60)}\`` : 'none'} · baseline ${s.baselineDone ? 'done' : 'not yet'}`,
        `Waiting for review: ${s.pendingReview}`,
        s.lastError ? `Last error: ${s.lastError}` : '',
      ].filter(Boolean).join('\n'))
    },
  }

  async function onButton (i) {
    const [kind, action] = i.customId.split(':')
    if (kind !== 'feedreview') return
    if (!isStaff(i)) return reply(i, 'Staff only.')

    const row = db.q.feedByMessage.get(i.message.id)
    if (!row || row.status !== 'pending_review') return reply(i, 'Already handled.')
    if (action === 'approve') {
      const messageId = await feedPublisher.publishReviewed(i.message)
      db.q.feedUpdate.run('posted', messageId, row.id)
    } else {
      db.q.feedUpdate.run('rejected', null, row.id)
    }
    return i.update({ content: `Realms Stories post **${action === 'approve' ? 'posted' : 'rejected'}** by <@${i.user.id}>.`, components: [], allowedMentions: NO_MENTIONS })
  }

  async function onInteraction (i) {
    try {
      if (i.isButton()) return await onButton(i)
      if (!i.isChatInputCommand() || i.commandName !== 'mc') return
      if (!cfg.allowedGuildIds.includes(i.guildId)) return reply(i, 'This command only works in the Vice servers.')
      const sub = i.options.getSubcommand()
      if (STAFF_SUBCOMMANDS.has(sub) && !isStaff(i)) return reply(i, 'Staff only.')
      return await handlers[sub](i)
    } catch (err) {
      staff.alert(`Command error (${i.isChatInputCommand?.() ? i.options.getSubcommand(false) : i.customId}): ${err.message}`)
      const payload = { content: 'Something went wrong. Staff have been told.', allowedMentions: NO_MENTIONS }
      if (i.deferred || i.replied) await i.editReply(payload).catch(() => {})
      else if (i.isRepliable?.()) await i.reply({ ...payload, flags: MessageFlags.Ephemeral }).catch(() => {})
    }
  }

  return { onInteraction }
}

module.exports = { buildCommands, createCommandHandler }

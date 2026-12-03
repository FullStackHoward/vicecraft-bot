'use strict'

// /mc slash commands and buttons (spec section 6). Registered in the Vice
// Gamers server (GUILD_ID) at boot. Staff = Manage Server permission or a role in STAFF_ROLE_IDS.

const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js')
const { sanitizeName, NO_MENTIONS } = require('./format')
const { formatDuration } = require('../core/activity')

const STAFF_SUBCOMMANDS = new Set(['status', 'feed'])

function buildCommands () {
  return [
    new SlashCommandBuilder()
      .setName('mc')
      .setDescription('ViceCraft Realm')
      .setDMPermission(false)
      .addSubcommand(s => s.setName('online').setDescription('Who is on the Realm right now'))
      .addSubcommand(s => s.setName('lastseen').setDescription('When a player was last on the Realm')
        .addStringOption(o => o.setName('player').setDescription('Gamertag').setRequired(true).setAutocomplete(true).setMaxLength(32)))
      .addSubcommand(s => s.setName('playtime').setDescription('How long a player has been on the Realm')
        .addStringOption(o => o.setName('player').setDescription('Gamertag').setRequired(true).setAutocomplete(true).setMaxLength(32)))
      .addSubcommand(s => s.setName('status').setDescription('Staff: bot status'))
      .addSubcommand(s => s.setName('feed').setDescription('Staff: Realm Feed poller status')),
  ].map(c => c.toJSON())
}

function ts (ms) { return ms ? `<t:${Math.floor(ms / 1000)}:R>` : 'never' }
function dt (ms, style = 'f') { return `<t:${Math.floor(ms / 1000)}:${style}>` }

function createCommandHandler (deps) {
  const { cfg, db, roster, activity, feed, feedPublisher, realm, staff, mode } = deps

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

    async lastseen (i) {
      const p = activity.findPlayer(i.options.getString('player', true))
      if (!p) return reply(i, 'Nobody by that name has been seen on the Realm since the bot started watching.')
      const name = `**${sanitizeName(p.gamertag || p.xuid, 32)}**`
      const s = activity.lastSeen(p.xuid)
      if (s.online) return reply(i, `${name} is on the Realm now (joined ${ts(s.since)}).`)
      if (s.at == null) return reply(i, `${name} has been seen, but the bot has no time on record.`)
      return reply(i, `${name} was last on the Realm ${ts(s.at)} (${dt(s.at)}).`)
    },

    async playtime (i) {
      const p = activity.findPlayer(i.options.getString('player', true))
      if (!p) return reply(i, 'Nobody by that name has been seen on the Realm since the bot started watching.')
      const name = `**${sanitizeName(p.gamertag || p.xuid, 32)}**`
      const week = activity.playtime(p.xuid, { days: 7 })
      const total = activity.playtime(p.xuid)
      return reply(i, [
        `${name}: ${formatDuration(week)} in the last 7 days, ${formatDuration(total)} in total.`,
        `-# Counted from ${dt(p.first_seen, 'D')}, only while the bot was watching the Realm.`,
      ].join('\n'))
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

  // Gamertags the bot has seen, for the lastseen and playtime player option.
  async function onAutocomplete (i) {
    const typed = String(i.options.getFocused() ?? '').replace(/[\\%_]/g, c => '\\' + c)
    const rows = db.q.searchSeen.all(`%${typed}%`)
    return i.respond(rows.slice(0, 25).filter(r => r.gamertag).map(r => ({ name: r.gamertag.slice(0, 100), value: r.xuid })))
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
      if (i.isAutocomplete() && i.commandName === 'mc') return await onAutocomplete(i)
      if (i.isButton()) return await onButton(i)
      if (!i.isChatInputCommand() || i.commandName !== 'mc') return
      if (i.guildId !== cfg.guildId) return reply(i, 'This command only works in the Vice Gamers server.')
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

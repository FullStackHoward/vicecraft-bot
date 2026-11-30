'use strict'

// /mc slash commands and buttons (spec section 6). Registered per guild at
// boot. Staff = Manage Server permission or a role in STAFF_ROLE_IDS.

const {
  SlashCommandBuilder, PermissionFlagsBits, MessageFlags,
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
} = require('discord.js')
const { sanitizeName, NO_MENTIONS } = require('./format')

const STAFF_SUBCOMMANDS = new Set(['status', 'enforcement', 'unlinked', 'assign', 'unban', 'audit', 'feed'])

function buildCommands () {
  return [
    new SlashCommandBuilder()
      .setName('mc')
      .setDescription('ViceCraft Realm')
      .setDMPermission(false)
      .addSubcommand(s => s.setName('link').setDescription('Link your Minecraft gamertag to your Discord account')
        .addStringOption(o => o.setName('gamertag').setDescription('Your Xbox gamertag, exactly as it shows in Minecraft').setRequired(true).setMaxLength(20)))
      .addSubcommand(s => s.setName('unlink').setDescription('Remove your gamertag link and the data stored for it'))
      .addSubcommand(s => s.setName('online').setDescription('Who is on the Realm right now'))
      .addSubcommand(s => s.setName('status').setDescription('Staff: bot and enforcement status'))
      .addSubcommand(s => s.setName('enforcement').setDescription('Staff: set the enforcement mode')
        .addStringOption(o => o.setName('mode').setDescription('off, dry-run or on').setRequired(true)
          .addChoices({ name: 'off', value: 'off' }, { name: 'dry-run', value: 'dry-run' }, { name: 'on', value: 'on' })))
      .addSubcommand(s => s.setName('unlinked').setDescription('Staff: recently seen players with no link'))
      .addSubcommand(s => s.setName('assign').setDescription('Staff: link a Discord member to a Realm player')
        .addUserOption(o => o.setName('user').setDescription('Discord member').setRequired(true))
        .addStringOption(o => o.setName('player').setDescription('Player seen on the Realm').setRequired(true).setAutocomplete(true)))
      .addSubcommand(s => s.setName('unban').setDescription('Staff: remove a Realm blocklist entry')
        .addStringOption(o => o.setName('player').setDescription('Player seen on the Realm').setRequired(true).setAutocomplete(true)))
      .addSubcommand(s => s.setName('audit').setDescription('Staff: list Realm members who are not linked'))
      .addSubcommand(s => s.setName('feed').setDescription('Staff: Realm Feed poller status')),
  ].map(c => c.toJSON())
}

function ts (ms) { return ms ? `<t:${Math.floor(ms / 1000)}:R>` : 'never' }

function createCommandHandler (deps) {
  const { cfg, db, links, enforcer, roster, announcer, feed, feedPublisher, realm, staff, runAudit, mode } = deps

  function isStaff (interaction) {
    const m = interaction.member
    if (!m) return false
    if (interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return true
    const roles = m.roles?.cache ? [...m.roles.cache.keys()] : (m.roles ?? [])
    return roles.some(r => cfg.staffRoleIds.includes(r))
  }

  const reply = (i, content, extra = {}) =>
    i.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: NO_MENTIONS, ...extra })

  // Resolves an autocomplete value ("xuid") or a typed gamertag to a seen player.
  function resolvePlayer (value) {
    if (/^\d{8,20}$/.test(value)) return db.q.getSeen.get(value) ?? null
    return db.q.seenByGamertag.get(value) ?? null
  }

  const handlers = {
    async link (i) {
      const gamertag = i.options.getString('gamertag', true)
      if (mode === 'rest') {
        const res = links.fileClaim(i.user.id, gamertag)
        if (!res.ok) return reply(i, res.reason === 'already_linked' ? 'You are already linked. Use `/mc unlink` first to change it.' : 'That does not look like an Xbox gamertag.')
        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`claim:approve:${res.claimId}`).setLabel('Approve').setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId(`claim:reject:${res.claimId}`).setLabel('Reject').setStyle(ButtonStyle.Danger),
        )
        await staff.sendRaw({
          content: `Link claim: <@${i.user.id}> says they are **${sanitizeName(res.gamertag)}**${res.xuid ? '' : ' (not seen on the Realm yet)'}. Approve only if you know this is them.`,
          components: [row],
        })
        return reply(i, `Got it. A staff member will confirm that **${sanitizeName(res.gamertag)}** is you. Realm events, posts and screenshots from the Realm are shared in this server.`)
      }
      const res = links.startLink(i.user.id, gamertag)
      if (!res.ok) {
        if (res.reason === 'already_linked') return reply(i, `You are already linked to **${sanitizeName(res.link.gamertag)}**. Use \`/mc unlink\` first to change it.`)
        return reply(i, 'That does not look like an Xbox gamertag. Use it exactly as it shows in Minecraft.')
      }
      return reply(i, [
        `Join the Realm as **${sanitizeName(res.gamertag)}** and type this in Realm chat within ${cfg.linkCodeTtlMinutes} minutes:`,
        `\`\`\`${res.display}\`\`\``,
        'The code only works from that gamertag. Realm events, posts and screenshots from the Realm are shared in this server.',
      ].join('\n'))
    },

    async unlink (i) {
      const link = links.unlink(i.user.id)
      if (!link) return reply(i, 'You have no gamertag linked.')
      db.logAction({ kind: 'unlink', xuid: link.xuid, gamertag: link.gamertag, reason: 'self', actor: i.user.id, result: 'ok' })
      return reply(i, `Unlinked **${sanitizeName(link.gamertag)}**.`)
    },

    async online (i) {
      const list = roster.list()
      if (!realm.connected()) return reply(i, 'The bot cannot see the Realm right now.')
      if (!list.length) return reply(i, 'Nobody is on the Realm right now.')
      return reply(i, `${list.length} on the Realm: ${list.map(p => sanitizeName(p.gamertag, 32)).join(', ')}`)
    },

    async status (i) {
      const s = enforcer.status()
      return reply(i, [
        `Mode: **${mode === 'rest' ? 'B (REST polling)' : 'A (observer)'}**, Realm ${realm.connected() ? 'connected' : '**not connected**'} since ${ts(realm.connectedAt())}`,
        `Uptime: ${ts(Date.now() - process.uptime() * 1000)} · roster: ${roster.size}`,
        `Enforcement: **${s.mode}** · waiting in grace: ${s.pending.length} · removals in the last hour: ${s.removalsLastHour}`,
        `Breaker: ${s.breakerTrippedAt ? `tripped ${ts(s.breakerTrippedAt)}` : 'ok'} · last removal: ${s.lastRemoval ? `${sanitizeName(s.lastRemoval.gamertag || s.lastRemoval.xuid)} ${ts(s.lastRemoval.at)}` : 'none'}`,
        `Database: ${db.healthy() ? 'ok' : '**unavailable**'}`,
      ].join('\n'))
    },

    async enforcement (i) {
      const m = i.options.getString('mode', true)
      const before = enforcer.setMode(m, i.user.id)
      return reply(i, `Enforcement ${before} -> **${m}**.`)
    },

    async unlinked (i) {
      const rows = db.q.recentUnlinked.all(25)
      if (!rows.length) return reply(i, 'No unlinked players seen.')
      return reply(i, rows.map(r => `${sanitizeName(r.gamertag || r.xuid, 32)} · last seen ${ts(r.last_seen)}`).join('\n'))
    },

    async assign (i) {
      const user = i.options.getUser('user', true)
      const p = resolvePlayer(i.options.getString('player', true))
      if (!p) return reply(i, 'No player by that name has been seen on the Realm.')
      const res = links.assign(user.id, p.xuid, p.gamertag, i.user.id)
      if (!res.ok) return reply(i, `**${sanitizeName(p.gamertag)}** is already linked to <@${res.link.discord_id}>.`)
      db.logAction({ kind: 'assign', xuid: p.xuid, gamertag: p.gamertag, reason: `to ${user.id}`, actor: i.user.id, result: 'ok' })
      await enforcer.onLinked(p.xuid, p.gamertag)
      announcer.linked(p.xuid)
      staff.log(`<@${i.user.id}> linked <@${user.id}> to **${sanitizeName(p.gamertag)}**.`)
      return reply(i, `Linked <@${user.id}> to **${sanitizeName(p.gamertag)}**.`)
    },

    async unban (i) {
      const p = resolvePlayer(i.options.getString('player', true))
      if (!p) return reply(i, 'No player by that name has been seen on the Realm.')
      await i.deferReply({ flags: MessageFlags.Ephemeral })
      const res = await enforcer.unban(p.xuid, p.gamertag, i.user.id)
      return i.editReply({ content: res.ok ? `Unbanned **${sanitizeName(p.gamertag)}**.` : `Unban failed: ${res.error}`, allowedMentions: NO_MENTIONS })
    },

    async audit (i) {
      await i.deferReply({ flags: MessageFlags.Ephemeral })
      try {
        const res = await runAudit(i.user.id)
        if (!res.ok) return i.editReply({ content: res.reason, allowedMentions: NO_MENTIONS })
        return i.editReply({ content: `${res.total} Realm members, ${res.unlinked.length} not linked. Details in the staff log.`, allowedMentions: NO_MENTIONS })
      } catch (err) {
        return i.editReply({ content: `Audit failed: ${err.message}`, allowedMentions: NO_MENTIONS })
      }
    },

    async feed (i) {
      if (!feed) return reply(i, 'The Realm Feed is off (FEED_SOURCE is empty).')
      const s = feed.status()
      return reply(i, [
        `Feed: ${s.paused ? '**paused (auth)**' : 'running'} · kinds: ${s.kinds.join(', ')}`,
        `Last poll ${ts(s.lastPollAt)} · last success ${ts(s.lastSuccessAt)} · failures in a row: ${s.failures}`,
        `Cursor: ${s.cursor ? `\`${String(s.cursor).slice(0, 60)}\`` : 'none'} · baseline ${s.baselineDone ? 'done' : 'not yet'}`,
        `Skipped for unlinked authors: ${s.skippedUnlinked} · waiting for review: ${s.pendingReview}`,
        s.lastError ? `Last error: ${s.lastError}` : '',
      ].filter(Boolean).join('\n'))
    },
  }

  async function onAutocomplete (i) {
    if (!isStaff(i)) return i.respond([])
    const typed = String(i.options.getFocused() ?? '').replace(/[\\%_]/g, c => '\\' + c)
    const rows = db.q.searchSeen.all(`%${typed}%`)
    return i.respond(rows.slice(0, 25).map(r => ({ name: `${r.gamertag || r.xuid}`.slice(0, 100), value: r.xuid })))
  }

  async function onButton (i) {
    const [kind, action, id] = i.customId.split(':')
    if (kind !== 'claim' && kind !== 'feedreview') return
    if (!isStaff(i)) return reply(i, 'Staff only.')

    if (kind === 'claim') {
      const res = links.decideClaim(Number(id), action === 'approve', i.user.id)
      if (!res.ok) {
        const why = { not_seen_yet: 'That gamertag has not been seen on the Realm yet; approve after they join once.', already_decided: 'Already decided.', xuid_taken: 'That player is already linked to someone else.' }[res.reason] ?? res.reason
        return reply(i, why)
      }
      if (res.approved) {
        db.logAction({ kind: 'assign', xuid: res.claim.xuid, gamertag: res.claim.claimed_gamertag, reason: `claim by ${res.claim.discord_id}`, actor: i.user.id, result: 'ok' })
        await enforcer.onLinked(res.claim.xuid, res.claim.claimed_gamertag)
        announcer.linked(res.claim.xuid)
      }
      return i.update({ content: `${i.message.content}\n**${res.approved ? 'Approved' : 'Rejected'}** by <@${i.user.id}>.`, components: [], allowedMentions: NO_MENTIONS })
    }

    // feedreview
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

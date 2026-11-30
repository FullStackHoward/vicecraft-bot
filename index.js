'use strict'

// ViceCraft Bot: Minecraft Bedrock Realm to Discord bridge and gatekeeper.
// Spec: docs/spec.md. One process under PM2.

require('dotenv').config({ quiet: true })

const cron = require('node-cron')
const { Client, GatewayIntentBits, Events, REST, Routes } = require('discord.js')

const { loadConfig } = require('./lib/config')
const { openDb } = require('./lib/core/db')
const { createRoster } = require('./lib/core/roster')
const { createLinks } = require('./lib/core/links')
const { createEnforcer } = require('./lib/core/enforcer')
const { createFeed } = require('./lib/core/feed')
const { createBridge } = require('./lib/core/bridge')
const { reconcile } = require('./lib/core/reconcile')
const { createStaffLog } = require('./lib/discord/staff')
const { createMembership } = require('./lib/discord/membership')
const { createAnnouncer } = require('./lib/discord/announcer')
const { createFeedPublisher } = require('./lib/discord/feedPublisher')
const { buildCommands, createCommandHandler } = require('./lib/discord/commands')
const { NO_MENTIONS } = require('./lib/discord/format')
const { makeAuthflow } = require('./lib/realm/auth')
const { createRealmRest } = require('./lib/realm/rest')
const { createRestPoller } = require('./lib/realm/poller')
const { createObserverSession } = require('./lib/realm/session')
const { fetchImage } = require('./lib/feed/media')
const { createFeedSource } = require('./lib/feed/source')

async function main () {
  const cfg = loadConfig()
  if (!cfg.discordToken || !cfg.discordClientId) throw new Error('DISCORD_TOKEN and DISCORD_CLIENT_ID are required')

  const db = openDb(cfg.dbPath)
  for (const xuid of cfg.exemptXuids) db.q.addExempt.run(xuid, 'EXEMPT_XUIDS')

  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
    allowedMentions: NO_MENTIONS, // layer 1 of 3 (spec 5.1)
  })

  const channelGetter = id => async () => {
    const ch = client.channels.cache.get(id) ?? await client.channels.fetch(id)
    if (!ch?.isTextBased()) throw new Error(`channel ${id} is not a text channel`)
    return ch
  }
  const getMinecraftChannel = channelGetter(cfg.minecraftChannelId)
  const staff = createStaffLog({ getChannel: channelGetter(cfg.staffLogChannelId) })
  const membership = createMembership({ client, guildIds: cfg.allowedGuildIds })

  // Realm access. The REST credential is the observer unless spike S4 showed
  // only the owner can remove players (D7).
  const restAuthDir = cfg.restCredential === 'owner' ? cfg.ownerAuthDir : cfg.observerAuthDir
  const rest = createRealmRest({ authflow: makeAuthflow(cfg.restCredential, restAuthDir), realmId: cfg.realmId })

  const source = cfg.botMode === 'rest'
    ? createRestPoller({ rest, intervalSeconds: cfg.rosterPollSeconds })
    : createObserverSession({ cfg, authflow: makeAuthflow('observer', cfg.observerAuthDir) })

  const roster = createRoster({ rejoinQuietSeconds: cfg.rejoinQuietSeconds })
  const links = createLinks({ db, ttlMinutes: cfg.linkCodeTtlMinutes })

  let bridge = null
  const enforcer = createEnforcer({
    db, cfg, rest, links, membership, staff,
    isOnline: xuid => roster.get(xuid) != null,
    sendIngameNotice: cfg.botMode === 'observer' ? p => bridge.sendNotice(p) : null,
  })

  const announcer = createAnnouncer({
    cfg,
    send: async payload => (await getMinecraftChannel()).send({ ...payload, allowedMentions: NO_MENTIONS }),
    isKnown: xuid => bridge.isKnown(xuid),
    onlineCount: () => roster.size,
  })

  bridge = createBridge({
    db, cfg, roster, announcer, enforcer, links, staff, source,
    notifyLinked: async ({ discordId, gamertag }) => {
      const user = await client.users.fetch(discordId)
      await user.send({ content: `Your Discord is now linked to ${gamertag} on the ViceCraft Realm.`, allowedMentions: NO_MENTIONS })
    },
  })

  source.on('down', ({ reason } = {}) => console.warn('[realm] down:', reason))

  const feedSource = createFeedSource(cfg)
  const feedPublisher = createFeedPublisher({ cfg, getChannel: getMinecraftChannel, staff })
  const feed = feedSource
    ? createFeed({ db, cfg, source: feedSource, links, membership, publisher: feedPublisher, media: { fetchImage }, staff })
    : null

  const runAudit = actor => reconcile({ rest, links, enforcer, cfg, staff, actor })
  const commands = createCommandHandler({
    cfg, db, links, enforcer, roster, announcer, feed, feedPublisher, staff, runAudit,
    mode: cfg.botMode,
    realm: { connected: bridge.connected, connectedAt: bridge.connectedAt },
  })

  client.on(Events.InteractionCreate, i => { commands.onInteraction(i) })
  client.on(Events.GuildMemberRemove, member => {
    if (!cfg.allowedGuildIds.includes(member.guild.id)) return
    enforcer.onDiscordLeave(member.id).catch(err => staff.alert(`Leave handling failed: ${err.message}`))
  })

  client.once(Events.ClientReady, async c => {
    console.log(`[discord] ready as ${c.user.tag}`)
    const restApi = new REST().setToken(cfg.discordToken)
    const body = buildCommands()
    for (const guildId of cfg.allowedGuildIds) {
      try {
        await restApi.put(Routes.applicationGuildCommands(cfg.discordClientId, guildId), { body })
      } catch (err) {
        staff.alert(`Registering commands in guild ${guildId} failed: ${err.message}`)
      }
    }
    // Owner is never removed. Owner-only reads may fail for an operator; S6.
    rest.getRealm().then(r => r.ownerXuid && enforcer.setOwner(r.ownerXuid)).catch(() => {})
    staff.log(`ViceCraft Bot started. Mode ${cfg.botMode === 'rest' ? 'B (REST polling)' : 'A (observer)'}, enforcement **${enforcer.getMode()}**, feed ${feed ? 'on' : 'off'}.`)

    try {
      source.start()
    } catch (err) {
      staff.alert(`Realm connection could not start: ${err.message}`)
    }
    feed?.start()
    if (cron.validate(cfg.reconcileCron)) {
      cron.schedule(cfg.reconcileCron, () => { runAudit('system').catch(err => staff.alert(`Reconcile failed: ${err.message}`)) })
    } else {
      staff.alert(`RECONCILE_CRON "${cfg.reconcileCron}" is not a valid cron expression; daily reconcile is off.`)
    }
  })

  const shutdown = async signal => {
    console.log(`[bot] ${signal}, shutting down`)
    feed?.stop()
    enforcer.stop()
    try { source.stop() } catch {}
    await client.destroy().catch(() => {})
    db.close()
    process.exit(0)
  }
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('unhandledRejection', err => {
    console.error('[bot] unhandled rejection:', err)
    staff.alert(`Unhandled error: ${err?.message ?? err}`)
  })

  await client.login(cfg.discordToken)
}

main().catch(err => {
  console.error('[bot] failed to start:', err.message)
  process.exit(1)
})

'use strict'

// ViceCraft Bot: posts Minecraft Bedrock Realm joins and Realms Stories to
// Discord. It only watches the Realm; it never removes or changes anything.
// Spec: docs/spec.md. One process under PM2.

require('dotenv').config({ quiet: true })

const { Client, GatewayIntentBits, Events, REST, Routes } = require('discord.js')

const { loadConfig } = require('./lib/config')
const { openDb } = require('./lib/core/db')
const { createRoster } = require('./lib/core/roster')
const { createFeed } = require('./lib/core/feed')
const { createBridge } = require('./lib/core/bridge')
const { createActivity } = require('./lib/core/activity')
const { createStaffLog } = require('./lib/discord/staff')
const { createAnnouncer } = require('./lib/discord/announcer')
const { createFeedPublisher } = require('./lib/discord/feedPublisher')
const { createPlayerList } = require('./lib/discord/playerlist')
const { buildCommands, createCommandHandler } = require('./lib/discord/commands')
const { NO_MENTIONS } = require('./lib/discord/format')
const { makeAuthflow } = require('./lib/realm/auth')
const { createRealmRest } = require('./lib/realm/rest')
const { createRestPoller } = require('./lib/realm/poller')
const { createGamertagResolver } = require('./lib/realm/gamertags')
const { createObserverSession } = require('./lib/realm/session')
const { fetchImage } = require('./lib/feed/media')
const { createFeedSource } = require('./lib/feed/source')
const { createBotConfig } = require('./lib/botConfig')
const { createRealmPost } = require('./lib/discord/realmPost')

async function main () {
  const cfg = loadConfig()
  if (!cfg.discordToken || !cfg.discordClientId) throw new Error('DISCORD_TOKEN and DISCORD_CLIENT_ID are required')

  const db = openDb(cfg.dbPath)

  const client = new Client({
    intents: [GatewayIntentBits.Guilds],
    allowedMentions: NO_MENTIONS, // layer 1 of 3 (spec 5.1)
  })

  const channelGetter = id => async () => {
    const ch = client.channels.cache.get(id) ?? await client.channels.fetch(id)
    if (!ch?.isTextBased()) throw new Error(`channel ${id} is not a text channel`)
    return ch
  }
  const getMinecraftChannel = channelGetter(cfg.minecraftChannelId)
  const staff = createStaffLog({ getChannel: channelGetter(cfg.staffLogChannelId) })

  // One Authflow per account, shared by everything that uses it, so two
  // instances never write the same token cache at once.
  let observerAuthflow = null
  const getObserverAuthflow = () => (observerAuthflow ??= makeAuthflow('observer', cfg.observerAuthDir))

  // Realm access. Mode A sits in the Realm as the observer account. Mode B
  // reads the player list over REST with whichever account spike S6 showed
  // can see it (REST_CREDENTIAL).
  let source
  let rest = null
  if (cfg.botMode === 'rest') {
    const authflow = cfg.restCredential === 'owner' ? makeAuthflow('owner', cfg.ownerAuthDir) : getObserverAuthflow()
    rest = createRealmRest({ authflow, realmId: cfg.realmId })
    // getRealm returns no names (spike S6), so look gamertags up on Xbox (S6b).
    const gamertags = createGamertagResolver({
      authflow,
      cachedName: xuid => db.q.getSeen.get(String(xuid))?.gamertag ?? null,
      onError: err => console.warn('[realm] gamertag lookup failed:', err.message),
    })
    source = createRestPoller({ rest, gamertags, intervalSeconds: cfg.rosterPollSeconds })
  } else {
    source = createObserverSession({ cfg, authflow: getObserverAuthflow() })
  }

  const roster = createRoster({ rejoinQuietSeconds: cfg.rejoinQuietSeconds })
  const announcer = createAnnouncer({
    cfg,
    send: async payload => (await getMinecraftChannel()).send({ ...payload, allowedMentions: NO_MENTIONS }),
    onlineCount: () => roster.size,
  })

  // Sessions a crash left open are closed at the last heartbeat, so downtime
  // never counts as playtime. The heartbeat is written every minute.
  const activity = createActivity({ db, roster })
  activity.recoverAfterCrash()
  activity.heartbeat()
  const heartbeat = setInterval(() => activity.heartbeat(), 60_000)
  heartbeat.unref()

  let playerList = null
  const bridge = createBridge({ db, roster, announcer, staff, source, onChange: () => playerList?.changed() })
  if (cfg.playerlistChannelId) {
    // Pinned and resurfaced once a day, in the same window as the Realm post.
    playerList = createPlayerList({
      db,
      getChannel: channelGetter(cfg.playerlistChannelId),
      roster,
      isConnected: bridge.connected,
      staff,
      botUserId: () => client.user?.id,
      postHour: cfg.realmPostHour,
      tz: cfg.realmPostTz,
    })
  }

  source.on('down', ({ reason } = {}) => console.warn('[realm] down:', reason))

  // The club feed is read with the observer's token (spike S5a). Its clubId
  // comes from getRealm, which any credential that can read the Realm returns.
  const feedSource = createFeedSource(cfg, cfg.feedSource ? {
    authflow: getObserverAuthflow(),
    getClubId: async () => (await (rest ?? createRealmRest({ authflow: getObserverAuthflow(), realmId: cfg.realmId })).getRealm()).clubId,
    onUnknownCode: code => staff.log(`Realm Feed: unknown Realm Event code \`${code}\`, posted with a generic title.`),
  } : {})
  const feedPublisher = createFeedPublisher({ cfg, getChannel: getMinecraftChannel, staff })
  const feed = feedSource
    ? createFeed({ db, cfg, source: feedSource, publisher: feedPublisher, media: { fetchImage }, staff })
    : null

  // The Realm post. Its channel and invite link are managed in Django admin and
  // read every 10 minutes; each refresh runs one pass of the post.
  let botConfig = null
  if (cfg.botApiSecret) {
    botConfig = createBotConfig({ db, secret: cfg.botApiSecret, staff })
    const realmPost = createRealmPost({
      db,
      botConfig,
      staff,
      guildId: cfg.guildId,
      postHour: cfg.realmPostHour,
      tz: cfg.realmPostTz,
      botUserId: () => client.user?.id,
      getChannel: async id => client.channels.cache.get(id) ?? await client.channels.fetch(id),
    })
    botConfig.onRefresh(() => realmPost.pass())
  }

  const commands = createCommandHandler({
    cfg, db, roster, activity, feed, feedPublisher, staff,
    mode: cfg.botMode,
    realm: { connected: bridge.connected, connectedAt: bridge.connectedAt },
  })

  client.on(Events.InteractionCreate, i => { commands.onInteraction(i) })

  client.once(Events.ClientReady, async c => {
    console.log(`[discord] ready as ${c.user.tag}`)
    const restApi = new REST().setToken(cfg.discordToken)
    const body = buildCommands()
    try {
      await restApi.put(Routes.applicationGuildCommands(cfg.discordClientId, cfg.guildId), { body })
    } catch (err) {
      staff.alert(`Registering commands in the server failed: ${err.message}`)
    }
    staff.log(`ViceCraft Bot started. Mode ${cfg.botMode === 'rest' ? 'B (REST polling)' : 'A (observer)'}, feed ${feed ? 'on' : 'off'}, live player list ${playerList ? 'on' : 'off'}, Realm post ${botConfig ? 'on' : 'off'}.`)

    try {
      source.start()
    } catch (err) {
      staff.alert(`Realm connection could not start: ${err.message}`)
    }
    feed?.start()
    playerList?.start()
    botConfig?.start()
  })

  const shutdown = async signal => {
    console.log(`[bot] ${signal}, shutting down`)
    feed?.stop()
    playerList?.stop()
    botConfig?.stop()
    clearInterval(heartbeat)
    try { source.stop() } catch {}
    db.q.closeAllSessions.run(Date.now())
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

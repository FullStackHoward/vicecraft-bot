'use strict'
// S2/S3 (and S7 helper): join the Realm and log every player_list and text packet in full.
// Usage: node spike/s2s3-observe.js [--as observer|test|owner] [--backend werift] [--minutes 10]
//        [--say "hello from the bot"] [--count-as owner|observer] [--version 1.26.60]
// --count-as polls getRealm every 30 s and logs the Realm's online count (S7: with vs without the bot).
const lib = require('./lib')

const SKIP_SKIN = rec => {
  const { skin_data: skin, ...rest } = rec
  return { ...rest, skin_data: skin ? '<omitted>' : undefined }
}
const slug = s => String(s).replace(/[^a-z0-9_-]/gi, '_').toLowerCase()

async function main () {
  const args = lib.parseArgs()
  const role = args.as || 'observer'
  const backend = args.backend || 'werift'
  const minutes = Number(args.minutes ?? 10)
  if (!(minutes > 0)) lib.fail('--minutes must be a positive number')
  const say = typeof args.say === 'string' ? args.say : null
  const { log, close } = lib.createLogger('s2s3-observe')

  const saved = new Set() // fixture kinds already saved (first of each only)
  const saveOnce = (kind, relPath, data) => {
    if (saved.has(kind)) return
    saved.add(kind)
    log('fixture_saved', { file: lib.saveFixture(relPath, data), kind })
  }
  const counts = { player_list_add: 0, player_list_remove: 0, text: 0, textByType: {}, addWithXuid: 0, addWithoutXuid: 0, textWithXuid: 0 }

  // S7 helper: Realm online count, before the bot connects and then every 30 s.
  let countTimer = null
  if (args['count-as']) {
    const api = lib.makeRealmApi(lib.makeAuthflow(args['count-as']))
    const realmId = lib.realmIdFrom(args)
    const poll = async phase => {
      try {
        const realm = await api.getRealm(realmId)
        const players = realm.players || []
        log('s7_count', { phase, online: players.filter(p => p.online === true).length, listed: players.length, maxPlayers: realm.maxPlayers })
      } catch (err) { log('s7_count_failed', { error: lib.describeHttpError(err) }) }
    }
    await poll('before_bot_connects')
    countTimer = setInterval(() => poll('during_run'), 30000)
  }

  const stats = await lib.runSessions({
    script: 's2s3-observe', role, backend, minutes, version: args.version, log,
    attach: (client, ctx) => {
      const t0 = Date.now()
      const phase = { startGame: false, spawned: false }
      const order = [] // packet names in arrival order until a few seconds after spawn
      let seq = 0
      let orderSaved = false
      const currentPhase = () => (phase.spawned ? 'after_spawn' : phase.startGame ? 'after_start_game_before_spawn' : 'before_start_game')

      client.on('packet', des => {
        const { name, params } = des.data
        seq++
        if (!orderSaved) order.push({ seq, ms: Date.now() - t0, name, phase: currentPhase() })
        if (name === 'start_game') {
          phase.startGame = true
          log('MARK_start_game', { seq, ms: Date.now() - t0, note: 'player_list records logged before this are baseline' })
        } else if (name === 'player_list') {
          const records = (params.records || []).map(SKIP_SKIN)
          const kind = records[0]?.type
          log('player_list', { seq, ms: Date.now() - t0, phase: currentPhase(), recordCount: records.length, records })
          for (const r of records) {
            if (r.type === 'add') {
              counts.player_list_add++
              if (r.xbox_user_id) counts.addWithXuid++
              else counts.addWithoutXuid++
            } else if (r.type === 'remove') counts.player_list_remove++
          }
          if (kind === 'add' || kind === 'remove') {
            const pkt = { _meta: { seq, phase: currentPhase(), protocol: client.options.version }, name, params: { records } }
            saveOnce(`player_list-${kind}`, `realm/player_list-${kind}.json`, pkt)
            if (records.some(r => r.type === 'add') && records.some(r => r.type === 'remove')) saveOnce('player_list-mixed', 'realm/player_list-mixed.json', pkt)
          }
        } else if (name === 'text') {
          counts.text++
          counts.textByType[params.type] = (counts.textByType[params.type] || 0) + 1
          if (params.xuid) counts.textWithXuid++
          log('text', { seq, ms: Date.now() - t0, phase: currentPhase(), type: params.type, category: params.category, source_name: params.source_name, message: params.message, parameters: params.parameters, xuid: params.xuid, platform_chat_id: params.platform_chat_id, needs_translation: params.needs_translation, full: params })
          const file = params.type === 'chat' ? 'text-chat.json' : `text-${slug(params.type)}.json`
          saveOnce(`text-${params.type}`, `realm/${file}`, { _meta: { seq, phase: currentPhase(), protocol: client.options.version }, name, params })
        }
      })

      client.on('spawn', () => {
        phase.spawned = true
        log('MARK_spawn', { ms: Date.now() - t0, note: 'records before this line are the baseline snapshot; after it are live events' })
        // Save the connect-time packet order a few seconds after spawn.
        setTimeout(() => {
          orderSaved = true
          log('fixture_saved', { file: lib.saveFixture('realm/connect-order.json', { protocol: client.options.version, transport: client.options.transport, order }) })
        }, 5000)
        if (say) {
          setTimeout(() => {
            const text = {
              needs_translation: false,
              category: 'authored',
              type: 'chat',
              source_name: client.username,
              message: say,
              xuid: '',
              platform_chat_id: '',
              has_filtered_message: false
            }
            try {
              client.queue('text', text)
              log('say_sent', { text })
            } catch (err) { log('say_failed', { error: err }) }
          }, 3000)
        }
      })
    }
  })

  if (countTimer) clearInterval(countTimer)
  log('summary', { stats, counts })
  lib.printSummary(stats, {
    'player_list add/remove': `${counts.player_list_add}/${counts.player_list_remove} (add with xbox_user_id: ${counts.addWithXuid}, without: ${counts.addWithoutXuid})`,
    'text packets': `${counts.text} by type ${JSON.stringify(counts.textByType)}, with xuid: ${counts.textWithXuid}`
  })
  close()
  process.exit(0)
}

main().catch(err => { console.error(err); process.exit(1) })

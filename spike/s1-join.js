'use strict'
// S1: can a bot client join the Realm over NetherNet and stay? Logs join timing, spawn, disconnects, memory.
// Usage: node spike/s1-join.js [--as observer|test|owner] [--backend werift|wrtc|auto] [--minutes 30] [--version 1.26.60]
const lib = require('./lib')

async function main () {
  const args = lib.parseArgs()
  const role = args.as || 'observer'
  const backend = args.backend || 'werift'
  const minutes = Number(args.minutes ?? 30)
  if (!(minutes > 0)) lib.fail('--minutes must be a positive number')
  const { log, close } = lib.createLogger('s1-join')

  log('start', { role, backend, minutes, node: process.version, version: args.version || lib.DEFAULT_VERSION, note: 'Cut the network once mid-run (Wi-Fi off 30s) to test reconnect. Ctrl-C prints the summary.' })
  const stats = await lib.runSessions({
    script: 's1-join', role, backend, minutes, version: args.version, log,
    attach: (client) => {
      // Log transport-level facts once connected, useful for the findings file.
      client.once('start_game', p => log('start_game', { runtime_entity_id: p.runtime_entity_id, game_type: p.player_gamemode, world_name: p.world_name, server_engine: p.server_engine }))
    }
  })
  log('summary', { stats })
  lib.printSummary(stats, {
    'what to record': 'working backend, join/spawn ms, whether Minecraft ownership was needed, slot use (see S7), memory trend, reconnect behaviour'
  })
  close()
  process.exit(0)
}

main().catch(err => { console.error(err); process.exit(1) })

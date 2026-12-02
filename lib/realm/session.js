'use strict'

// Mode A observer: a bot-controlled Bedrock client sitting in the Realm over
// NetherNet (spec 2.3, 3). NOT IMPLEMENTED until spike S1 and S2 confirm
// that bedrock-protocol can join this Realm and what the packets carry.
//
// The rest of the bot already consumes this interface, so the real version
// only has to emit these events from bedrock-protocol packets:
//
//   'connecting'                         before each join attempt
//   'baseline'                           connected; roster records that follow are baseline
//   'self'      { xuid }                 the observer's own XUID (start_game / login)
//   'add'       { xuid, gamertag, platform, uuid }   player_list add record
//   'remove'    { uuid }                 player_list remove record
//   'ready'                              spawned; baseline is over
//   'down'      { reason }               connection lost; it reconnects itself
//
// It only listens. It never sends chat or commands into the Realm.
// See spike/s2s3-observe.js for the packet handling to lift.

const { EventEmitter } = require('node:events')

function createObserverSession () {
  const emitter = new EventEmitter()
  emitter.start = () => {
    throw new Error('BOT_MODE=observer (Mode A) is not implemented until spike S1 and S2 pass. Use BOT_MODE=rest, or finish lib/realm/session.js from the spike findings.')
  }
  emitter.stop = () => {}
  emitter.connected = false
  return emitter
}

module.exports = { createObserverSession }

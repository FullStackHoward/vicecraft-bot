'use strict'
// S6: does the REST read path (getRealm) work, and what does the players array look like?
// Usage: node spike/s6-getrealm.js --as observer|owner|test [--realm <id>]
const lib = require('./lib')

async function main () {
  const args = lib.parseArgs()
  const role = args.as
  if (!role) lib.fail('Pass --as observer|owner|test')
  const realmId = lib.realmIdFrom(args)
  const { log, close } = lib.createLogger('s6-getrealm')

  const api = lib.makeRealmApi(lib.makeAuthflow(role))
  let realm
  try {
    realm = await api.getRealm(realmId)
  } catch (err) {
    log('getRealm_failed', { role, realmId, error: lib.describeHttpError(err) })
    console.log('\nS6 RESULT: getRealm FAILED for this credential. Try another --as role.')
    close()
    process.exit(1)
  }

  const players = Array.isArray(realm.players) ? realm.players : null
  const first = players?.[0]
  const summary = {
    role,
    realmId: realm.id,
    name: realm.name,
    state: realm.state,
    worldType: realm.worldType,
    maxPlayers: realm.maxPlayers,
    clubId: realm.clubId,
    member: realm.member,
    playersIsArray: Boolean(players),
    playerCount: players?.length ?? null,
    firstPlayerKeys: first ? Object.keys(first) : null,
    onlineValues: players ? [...new Set(players.map(p => p.online))] : null,
    onlineCount: players ? players.filter(p => p.online === true).length : null,
    emptyNames: players ? players.filter(p => !p.name).length : null,
    nonEmptyNames: players ? players.filter(p => p.name).length : null,
    operators: players ? players.filter(p => p.operator).length : null,
    allRealmKeys: Object.keys(realm)
  }
  log('getRealm_summary', summary)
  const file = lib.saveFixture('realm/getRealm.json', { fetchedAs: role, fetchedAt: new Date().toISOString(), realm })
  console.log(`\nSaved ${file}`)
  console.log(`S6: maxPlayers=${summary.maxPlayers} players=${summary.playerCount} online=${summary.onlineCount} emptyNames=${summary.emptyNames} firstPlayerKeys=${(summary.firstPlayerKeys || []).join(',')}`)
  close()
}

main().catch(err => { console.error(err); process.exit(1) })

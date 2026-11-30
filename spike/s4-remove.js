'use strict'
// S4: who can remove (or ban) a player? Dry run by default; pass --really to perform.
// Usage: node spike/s4-remove.js --as observer|owner --xuid <xuid> [--realm <id>] [--ban | --unban] [--really]
// This script never calls deleteRealm, resetRealm, changeRealmState, opRealmPlayer or deopRealmPlayer.
const lib = require('./lib')

async function main () {
  const args = lib.parseArgs()
  const role = args.as
  if (!['observer', 'owner'].includes(role)) lib.fail('Pass --as observer|owner')
  const xuid = String(args.xuid || '')
  if (!/^\d{10,20}$/.test(xuid)) lib.fail('Pass --xuid <numeric xuid> (the player to act on)')
  if (args.ban && args.unban) lib.fail('Choose one of --ban or --unban')
  const mode = args.ban ? 'ban' : args.unban ? 'unban' : 'remove'
  const really = args.really === true
  const realmId = lib.realmIdFrom(args)
  const { log, close } = lib.createLogger('s4-remove')

  console.log('\n' + '!'.repeat(64))
  console.log(`  WARNING: S4 can ${really ? 'REALLY' : 'otherwise'} ${mode.toUpperCase()} a player on the LIVE Realm.`)
  console.log(`  Mode=${mode}  acting as=${role}  target xuid=${xuid}  ${really ? 'LIVE RUN (--really)' : 'DRY RUN (add --really to perform)'}`)
  console.log('  Only use a test account as the target. Never target the owner.')
  console.log('!'.repeat(64) + '\n')

  const authflow = lib.makeAuthflow(role)
  const api = lib.makeRealmApi(authflow)

  // Step 1: getRealm (also shows whether this credential can read players at all).
  let realm
  try {
    realm = await api.getRealm(realmId)
    const target = (realm.players || []).find(p => String(p.uuid ?? p.xuid) === xuid)
    log('getRealm_ok', { role, realmId, maxPlayers: realm.maxPlayers, playerCount: realm.players?.length, ownerUUID: realm.ownerUUID, targetEntry: target || null })
    if (String(realm.ownerUUID) === xuid) lib.fail('Target xuid is the Realm owner. Refusing.')
  } catch (err) {
    log('getRealm_failed', { role, realmId, error: lib.describeHttpError(err) })
    console.log('getRealm failed for this credential; the action below will probably fail too, continuing so the denial is recorded.')
  }

  const call = { remove: 'removePlayerFromRealm', ban: 'banPlayerFromRealm', unban: 'unbanPlayerFromRealm' }[mode]
  if (!really) {
    log('dry_run', { would_call: `${call}(${realmId}, ${xuid})`, role })
    console.log(`DRY RUN: would call ${call}(${realmId}, ${xuid}) as ${role}. Nothing sent.`)
    close()
    return
  }

  console.log('Performing in 5 seconds. Ctrl-C now to abort.')
  await lib.sleep(5000)
  try {
    if (mode === 'remove') {
      const updated = await api.removePlayerFromRealm(realmId, xuid)
      log('remove_ok', { role, xuid, playersAfter: updated.players?.length, targetStillListed: (updated.players || []).some(p => String(p.uuid ?? p.xuid) === xuid) })
    } else if (mode === 'ban') {
      await api.banPlayerFromRealm(realmId, xuid)
      log('ban_ok', { role, xuid })
    } else {
      await api.unbanPlayerFromRealm(realmId, xuid)
      log('unban_ok', { role, xuid })
    }
    console.log(`\nS4 RESULT: ${call} SUCCEEDED as ${role}. Now check in game what the player saw, and whether their invite link still works.`)
  } catch (err) {
    const e = lib.describeHttpError(err)
    log(`${mode}_denied_or_failed`, { role, xuid, error: e })
    console.log(`\nS4 RESULT: ${call} FAILED as ${role}: HTTP ${e.status ?? '?'} ${e.statusText ?? ''} ${e.body ?? e.message ?? ''}`)
    process.exitCode = 1
  }
  close()
}

main().catch(err => { console.error(err); process.exit(1) })

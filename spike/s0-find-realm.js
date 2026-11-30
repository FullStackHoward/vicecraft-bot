'use strict'
// S0: find the Realm id to put in REALM_ID. Read-only; it never accepts an invite.
// Usage: node spike/s0-find-realm.js --as owner      (lists every Realm the owner account can see)
//        node spike/s0-find-realm.js --as observer   (looks up REALM_INVITE_CODE without accepting it)
const lib = require('./lib')

async function main () {
  const args = lib.parseArgs()
  const role = args.as || 'owner'
  const api = lib.makeRealmApi(lib.makeAuthflow(role))

  if (role === 'owner') {
    const realms = await api.getRealms()
    if (!realms.length) lib.fail('This account sees no Realms. Sign in as the account that owns the Realm.')
    console.log('\nRealms this account can see:')
    for (const r of realms) console.log(`  REALM_ID=${r.id}   name="${r.name}"   owner=${r.owner}   state=${r.state}`)
    console.log('\nCopy the REALM_ID line for the ViceCraft Realm into spike/.env.')
    return
  }

  const code = process.env.REALM_INVITE_CODE?.trim()
  if (!code) lib.fail('Set REALM_INVITE_CODE in spike/.env, or run with --as owner.')
  const realm = await api.getRealmFromInvite(code, false) // false = look up only, do not accept
  console.log(`\nREALM_ID=${realm.id}   name="${realm.name}"   already a member: ${realm.member}`)
  console.log('Copy the REALM_ID line into spike/.env.')
}

main().catch(err => {
  console.error('S0 failed:', lib.describeHttpError(err))
  process.exit(1)
})

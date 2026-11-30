'use strict'

// One-time device-code sign-in for a bot account (spec 8 item 4). Run it in a
// terminal on the server:  npm run login -- observer   (or: owner)
// It prints a URL and a code; sign in there as the matching Microsoft account.
// The token cache is written to OBSERVER_AUTH_DIR / OWNER_AUTH_DIR (mode 700).

require('dotenv').config({ quiet: true })
const { makeAuthflow } = require('../lib/realm/auth')

const role = process.argv[2]
const dirs = { observer: process.env.OBSERVER_AUTH_DIR, owner: process.env.OWNER_AUTH_DIR }
if (!dirs[role]) {
  console.error('Usage: npm run login -- observer|owner   (and set OBSERVER_AUTH_DIR / OWNER_AUTH_DIR in .env)')
  process.exit(1)
}

const flow = makeAuthflow(role, dirs[role], {
  onCode: res => {
    console.log(`\nSign in as the ${role} account:\n  ${res.verification_uri}\n  code: ${res.user_code}\n`)
  },
})

flow.getXboxToken()
  .then(t => { console.log(`Signed in. Gamertag hash cached for ${role}; XUID ${t.userXUID ?? '(not returned)'}.`) })
  .catch(err => { console.error('Sign-in failed:', err.message); process.exit(1) })

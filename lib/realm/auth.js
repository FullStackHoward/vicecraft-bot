'use strict'

// Microsoft/Xbox sign-in for the bot's accounts (spec section 8 item 4).
// The token cache lives in a directory outside any web root, mode 700.
// First sign-in is a device-code flow that Howard runs once in a terminal
// (`npm run login -- observer`); the bot itself never prompts.

const fs = require('node:fs')
const { Authflow, Titles } = require('prismarine-auth')

// Same title and flow bedrock-protocol uses by default, so one cache serves
// both the game client (Mode A) and the Realms REST calls.
const AUTH_OPTIONS = Object.freeze({
  authTitle: Titles.MinecraftNintendoSwitch,
  deviceType: 'Nintendo',
  flow: 'live',
})

function ensurePrivateDir (dir) {
  if (!dir) throw new Error('auth cache directory is not set')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.chmodSync(dir, 0o700)
}

// `onCode` is only passed by the interactive login script. Without it, a
// missing or expired cache makes the flow fail instead of waiting for a human.
function makeAuthflow (label, dir, { onCode } = {}) {
  ensurePrivateDir(dir)
  const codeCallback = onCode || (() => {
    throw new Error(`${label} account needs a fresh sign-in: run "npm run login -- ${label}" on the server`)
  })
  return new Authflow(label, dir, { ...AUTH_OPTIONS }, codeCallback)
}

module.exports = { makeAuthflow, AUTH_OPTIONS, ensurePrivateDir }

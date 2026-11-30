'use strict'
// Shared helpers for the Phase 0 spike scripts. Throwaway code, not part of the bot.
const fs = require('fs')
const os = require('os')
const path = require('path')

const SPIKE_DIR = __dirname
const ROOT = path.resolve(SPIKE_DIR, '..')
const OUT_DIR = path.join(SPIKE_DIR, 'out')
const FIXTURE_DIR = path.join(ROOT, 'test', 'fixtures')

require('dotenv').config({ path: path.join(SPIKE_DIR, '.env'), quiet: true })

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

function fail (message, code = 2) {
  console.error(`\nERROR: ${message}\n`)
  process.exit(code)
}

function requireEnv (...names) {
  const missing = names.filter(n => !process.env[n] || !String(process.env[n]).trim())
  if (missing.length) {
    fail(`Missing environment variable(s): ${missing.join(', ')}\n` +
      `Copy spike/.env.example to spike/.env and fill them in (see spike/README.md).`)
  }
  return Object.fromEntries(names.map(n => [n, String(process.env[n]).trim()]))
}

function parseArgs (argv = process.argv.slice(2)) {
  const args = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { args._.push(a); continue }
    let key = a.slice(2)
    let val
    const eq = key.indexOf('=')
    if (eq >= 0) {
      val = key.slice(eq + 1)
      key = key.slice(0, eq)
    } else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) {
      val = argv[++i]
    } else {
      val = true
    }
    args[key] = val
  }
  return args
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const mb = bytes => Math.round(bytes / 1048576 * 10) / 10

// ---------------------------------------------------------------------------
// Redaction and JSON
// ---------------------------------------------------------------------------

const secrets = new Set()
function registerSecret (value) {
  if (typeof value === 'string' && value.length >= 6) secrets.add(value)
}
registerSecret(process.env.REALM_INVITE_CODE)

const SENSITIVE_KEY = /^(authorization|proxy-authorization|cookie|set-cookie|token|access_token|refresh_token|id_token|xststoken|usertoken|devicetoken|titletoken|multiplayertoken|userhash|password|secret|client_secret|signature|sig|sessionticket|entitytoken|x-xbl-.*token)$/i
const JWT = /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g
const AUTH_HEADER = /\b(XBL3\.0|Bearer|MSAuth1\.0)\s+[^\s"',]+/gi
const LONG_BLOB = /[A-Za-z0-9+/_-]{40,}={0,2}/g
const URL_RE = /(https?:\/\/[^\s"'<>]+)/

function redactUrl (url) {
  const q = url.indexOf('?')
  if (q < 0 || url.slice(q + 1) === '<stripped>') return url
  const params = url.slice(q + 1).split('&').filter(Boolean).map(p => `${p.split('=')[0]}=<redacted>`)
  return `${url.slice(0, q)}?${params.join('&')}`
}

function redactString (input) {
  let s = input
  for (const secret of secrets) s = s.split(secret).join('<secret>')
  s = s.replace(AUTH_HEADER, '$1 <redacted>').replace(JWT, '<jwt-redacted>')
  // Odd indexes are URLs (kept readable, query values removed); even indexes are plain text.
  return s.split(URL_RE).map((part, i) => {
    if (i % 2) return redactUrl(part)
    // Long pure-hex strings are ids and hashes, keep them. Everything else this long looks like a token.
    return part.replace(LONG_BLOB, m => (/^[0-9a-f]+$/i.test(m) ? m : '<long-blob-redacted>'))
  }).join('')
}

// Returns a deep, JSON-safe copy with anything token-like removed. BigInt becomes a string.
function redact (value, depth = 0, seen = new WeakSet()) {
  if (value === null || value === undefined) return value
  switch (typeof value) {
    case 'string': return redactString(value)
    case 'bigint': return value.toString()
    case 'number': case 'boolean': return value
    case 'function': case 'symbol': return undefined
  }
  if (value instanceof Date) return value.toISOString()
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) return `<${value.byteLength} bytes>`
  if (value instanceof Error) {
    return { name: value.name, message: redactString(String(value.message)), code: value.code, stack: redactString(String(value.stack || '').split('\n').slice(0, 4).join('\n')) }
  }
  if (depth > 20) return '<max-depth>'
  if (seen.has(value)) return '<circular>'
  seen.add(value)
  if (Array.isArray(value)) return value.map(v => redact(v, depth + 1, seen))
  const out = {}
  for (const [k, v] of Object.entries(value)) {
    out[k] = SENSITIVE_KEY.test(k) && v !== null && v !== undefined && v !== '' ? '<redacted>' : redact(v, depth + 1, seen)
  }
  return out
}

const bigintReplacer = (_k, v) => (typeof v === 'bigint' ? v.toString() : v)
function safeStringify (value, indent) {
  return JSON.stringify(value, bigintReplacer, indent)
}

// ---------------------------------------------------------------------------
// Logger and fixtures
// ---------------------------------------------------------------------------

function createLogger (script) {
  fs.mkdirSync(OUT_DIR, { recursive: true, mode: 0o700 })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const file = path.join(OUT_DIR, `${script}-${stamp}.jsonl`)
  const fd = fs.openSync(file, 'a', 0o600)
  function log (event, data = {}, consoleLimit = 1500) {
    const rec = redact({ ...data, t: new Date().toISOString(), event })
    const line = safeStringify(rec)
    fs.writeSync(fd, line + '\n')
    const { t, event: ev, ...rest } = rec
    let shown = Object.keys(rest).length ? safeStringify(rest) : ''
    if (shown.length > consoleLimit) shown = shown.slice(0, consoleLimit) + ` ...(+${shown.length - consoleLimit} chars, see log file)`
    console.log(`${t.slice(11, 23)} ${ev}${shown ? ' ' + shown : ''}`)
  }
  console.log(`Logging to ${file}`)
  return { log, file, close: () => { try { fs.closeSync(fd) } catch {} } }
}

// relPath is relative to test/fixtures, e.g. 'realm/getRealm.json'
function saveFixture (relPath, data) {
  const full = path.resolve(FIXTURE_DIR, relPath)
  if (!full.startsWith(FIXTURE_DIR + path.sep)) throw new Error(`Fixture path escapes test/fixtures: ${relPath}`)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, safeStringify(redact(data), 2) + '\n')
  return path.relative(ROOT, full)
}

// ---------------------------------------------------------------------------
// Auth and Realms REST
// ---------------------------------------------------------------------------

const ROLE_ENV = { observer: 'OBSERVER_AUTH_DIR', owner: 'OWNER_AUTH_DIR', test: 'TEST_AUTH_DIR' }

function roleHasEnv (role) {
  return Boolean(ROLE_ENV[role] && process.env[ROLE_ENV[role]]?.trim())
}

function authDir (role) {
  const envName = ROLE_ENV[role]
  if (!envName) fail(`Unknown role "${role}". Use one of: ${Object.keys(ROLE_ENV).join(', ')}`)
  let dir = requireEnv(envName)[envName]
  if (dir.startsWith('~')) dir = path.join(os.homedir(), dir.slice(1))
  dir = path.resolve(SPIKE_DIR, dir)
  if (dir.includes(`${path.sep}public_html`)) {
    console.warn(`WARNING: ${envName} is under public_html. Token caches must live outside any web root.`)
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  try { fs.chmodSync(dir, 0o700) } catch {}
  return dir
}

function printMsaCode (res) {
  const bar = '='.repeat(64)
  console.log(`\n${bar}\n  MICROSOFT SIGN-IN REQUIRED (device code, done once per account)\n${bar}`)
  console.log(`  1. Open:  ${res.verification_uri}`)
  console.log(`  2. Enter: ${res.user_code}`)
  console.log('  3. Sign in as the ACCOUNT THIS ROLE IS FOR (not your personal account).')
  console.log(`  Code expires in ${Math.round((res.expires_in || 900) / 60)} minutes.\n${bar}\n`)
}

// Same identity bedrock-protocol uses by default (Nintendo Switch title, live flow),
// so the cache is shared with createClient when we hand it this Authflow.
function makeAuthflow (role) {
  const { Authflow, Titles } = require('prismarine-auth')
  const dir = authDir(role)
  return new Authflow(role, dir, { flow: 'live', authTitle: Titles.MinecraftNintendoSwitch, deviceType: 'Nintendo' }, printMsaCode)
}

const DEFAULT_VERSION = '1.26.60'

function makeRealmApi (authflow, version = DEFAULT_VERSION) {
  const { RealmAPI } = require('prismarine-realms')
  return RealmAPI.from(authflow, 'bedrock', { minecraftVersion: version.startsWith('1.') ? version : `1.${version}` })
}

function realmIdFrom (args) {
  const id = args.realm || process.env.REALM_ID
  if (!id) fail('Need a Realm id: set REALM_ID in spike/.env or pass --realm <id>.')
  return String(id)
}

// Realms API errors are thrown as Error("<status> <statusText> <body>").
function describeHttpError (err) {
  const m = /^(\d{3})\s+([^{[]*?)\s*([{[].*)?$/s.exec(String(err.message))
  if (!m) return { status: null, message: String(err.message) }
  return { status: Number(m[1]), statusText: m[2], body: (m[3] || '').slice(0, 2000) }
}

// ---------------------------------------------------------------------------
// Joining a Realm (S1, S2, S3 share this)
// ---------------------------------------------------------------------------

function buildClientOptions ({ role, backend, version, log, authflow }) {
  const realms = {}
  if (process.env.REALM_INVITE_CODE?.trim()) realms.realmInvite = process.env.REALM_INVITE_CODE.trim()
  else if (process.env.REALM_ID?.trim()) realms.realmId = process.env.REALM_ID.trim()
  else fail('Set REALM_INVITE_CODE (preferred for a member account) or REALM_ID in spike/.env.')
  if (!['werift', 'wrtc', 'auto'].includes(backend)) fail(`--backend must be werift, wrtc or auto (got "${backend}")`)
  const opts = {
    authflow,
    username: role,
    realms,
    // Never load the native raknet-native addon: install ran with --ignore-scripts.
    raknetBackend: 'jsp-raknet',
    useRaknetWorkers: false,
    nethernet: { webrtcBackend: backend },
    conLog: (...a) => log('lib_conlog', { msg: a.join(' ') })
  }
  if (version) opts.version = version
  return opts
}

// Runs one client at a time with reconnect and backoff until the deadline or SIGINT.
// attach(client, ctx) lets a script add its own packet handlers before the client starts connecting.
async function runSessions ({ script, role, backend, version, minutes, maxAttempts = 30, log, attach }) {
  const bedrock = require('bedrock-protocol')
  const authflow = makeAuthflow(role)
  const stats = { script, role, backend, startedAt: new Date().toISOString(), attempts: [], memory: [], stoppedBy: 'deadline' }
  const deadline = Date.now() + minutes * 60000
  let stopping = false
  let current = null
  let wake = null

  const memTimer = setInterval(() => {
    const m = process.memoryUsage()
    const row = { rssMB: mb(m.rss), heapUsedMB: mb(m.heapUsed), externalMB: mb(m.external) }
    stats.memory.push({ t: new Date().toISOString(), ...row })
    log('memory', row)
  }, 60000)

  const onSigint = () => {
    if (stopping) process.exit(130)
    stopping = true
    stats.stoppedBy = 'SIGINT'
    log('sigint', { note: 'closing; press Ctrl-C again to force quit' })
    try { current?.close() } catch {}
    wake?.()
  }
  process.on('SIGINT', onSigint)

  let failures = 0
  for (let attempt = 1; !stopping && Date.now() < deadline && attempt <= maxAttempts; attempt++) {
    const rec = { attempt, startedAt: new Date().toISOString(), joinMs: null, spawnMs: null, closedAfterMs: null, endReason: null }
    stats.attempts.push(rec)
    const t0 = Date.now()
    log('connect_start', { attempt, backend, role })
    const client = bedrock.createClient(buildClientOptions({ role, backend, version, log, authflow }))
    current = client
    const info = { attempt, t0, client, lastKick: null, lastError: null, spawned: false }

    client.on('status', s => log('status', { attempt, status: s, ms: Date.now() - t0 }))
    client.on('join', () => { rec.joinMs = Date.now() - t0; log('join', { attempt, ms: rec.joinMs }) })
    client.on('spawn', () => {
      rec.spawnMs = Date.now() - t0
      info.spawned = true
      log('spawn', { attempt, ms: rec.spawnMs, version: client.options.version, transport: client.options.transport, username: client.username })
    })
    client.on('kick', p => { info.lastKick = p; log('kick', { attempt, packet: p }) })
    client.on('error', e => { info.lastError = e; log('client_error', { attempt, error: e }) })
    attach?.(client, { attempt, log, info })

    await new Promise(resolve => {
      wake = resolve
      client.on('close', () => {
        rec.closedAfterMs = Date.now() - t0
        rec.endReason = info.lastKick ? `kick: ${info.lastKick.message || info.lastKick.reason || 'no message'}` : info.lastError ? `error: ${info.lastError.message}` : 'closed without reason'
        log('close', { attempt, afterMs: rec.closedAfterMs, spawned: info.spawned, reason: rec.endReason })
        resolve()
      })
      const left = deadline - Date.now()
      const timer = setTimeout(() => {
        stats.stoppedBy = 'deadline'
        log('deadline_reached', { attempt })
        try { client.disconnect('spike finished') } catch {}
        try { client.close() } catch {}
        resolve()
      }, Math.max(left, 0))
      client.once('close', () => clearTimeout(timer))
    })
    wake = null
    if (stopping || Date.now() >= deadline) break

    // A session that spawned and lasted a while resets the backoff.
    if (info.spawned && rec.closedAfterMs > 60000) failures = 0
    else failures++
    const delay = Math.min(2 ** Math.min(failures, 6) * 1000, 60000)
    log('reconnect_wait', { attempt, failures, delayMs: delay })
    await new Promise(resolve => { wake = resolve; setTimeout(resolve, delay) })
    wake = null
  }

  clearInterval(memTimer)
  process.off('SIGINT', onSigint)
  stats.endedAt = new Date().toISOString()
  return stats
}

function printSummary (stats, extra = {}) {
  const lines = []
  lines.push('', '=== SUMMARY ===')
  lines.push(`script=${stats.script} role=${stats.role} backend=${stats.backend} stoppedBy=${stats.stoppedBy}`)
  lines.push(`started ${stats.startedAt}  ended ${stats.endedAt}`)
  lines.push(`attempts: ${stats.attempts.length}, spawned: ${stats.attempts.filter(a => a.spawnMs != null).length}`)
  for (const a of stats.attempts) {
    lines.push(`  #${a.attempt} join=${a.joinMs ?? '-'}ms spawn=${a.spawnMs ?? '-'}ms lasted=${a.closedAfterMs ?? 'until exit'}ms end=${a.endReason ?? 'still open at exit'}`)
  }
  if (stats.memory.length) {
    const first = stats.memory[0]
    const last = stats.memory[stats.memory.length - 1]
    lines.push(`memory: first rss=${first.rssMB}MB heap=${first.heapUsedMB}MB, last rss=${last.rssMB}MB heap=${last.heapUsedMB}MB (${stats.memory.length} samples)`)
  }
  for (const [k, v] of Object.entries(extra)) lines.push(`${k}: ${typeof v === 'string' ? v : safeStringify(v)}`)
  console.log(lines.join('\n'))
}

module.exports = {
  SPIKE_DIR, ROOT, OUT_DIR, FIXTURE_DIR, DEFAULT_VERSION,
  fail, requireEnv, parseArgs, sleep, mb,
  redact, redactString, redactUrl, safeStringify, registerSecret,
  createLogger, saveFixture,
  roleHasEnv, makeAuthflow, makeRealmApi, realmIdFrom, describeHttpError,
  buildClientOptions, runSessions, printSummary
}

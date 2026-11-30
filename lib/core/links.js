'use strict'

// Gamertag <-> Discord member links (spec 5.2 "Linking").
//
// Mode A: /mc link issues a one-time code bound to the Discord user AND the
// claimed gamertag. The code is accepted only from a Realm chat message whose
// sender matches that gamertag, so someone who reads it in chat cannot reuse it.
// Mode B: no chat, so /mc link files a claim that staff approve.

const crypto = require('node:crypto')

// No 0/O/1/I/L so codes survive being read off a screen and typed on a console.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
const CODE_LEN = 6
const CODE_PREFIX = 'VC-'
const CODE_RE = /\bVC-?([23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6})\b/i

// Xbox gamertags: letters, digits and single spaces, up to 15 characters, plus
// an optional #1234 suffix for modern tags. Generous on purpose; the code
// check is what proves ownership.
const GAMERTAG_RE = /^[A-Za-z0-9](?:[A-Za-z0-9 ]{0,14}[A-Za-z0-9])?(?:#\d{1,4})?$/

function normalizeGamertag (raw) {
  const tag = String(raw ?? '').trim().replace(/\s+/g, ' ')
  return GAMERTAG_RE.test(tag) ? tag : null
}

function sameGamertag (a, b) {
  if (!a || !b) return false
  // Bedrock sometimes reports a suffixed tag without the "#".
  const norm = s => String(s).toLowerCase().replace(/[#\s]/g, '')
  return norm(a) === norm(b)
}

function newCode () {
  let s = ''
  for (let i = 0; i < CODE_LEN; i++) s += ALPHABET[crypto.randomInt(ALPHABET.length)]
  return s
}

function createLinks ({ db, ttlMinutes = 10, now = Date.now }) {
  const { q } = db

  function getByDiscord (discordId) { return q.linkByDiscord.get(String(discordId)) ?? null }
  function getByXuid (xuid) { return q.linkByXuid.get(String(xuid)) ?? null }

  // Returns { ok: true, code, display, expiresAt } or { ok: false, reason }.
  function startLink (discordId, rawGamertag) {
    const gamertag = normalizeGamertag(rawGamertag)
    if (!gamertag) return { ok: false, reason: 'bad_gamertag' }
    const existing = getByDiscord(discordId)
    if (existing) return { ok: false, reason: 'already_linked', link: existing }
    const at = now()
    q.purgeCodes.run(at - 24 * 3600 * 1000)
    q.expireCodesFor.run(at, String(discordId))
    let code
    for (let i = 0; i < 5; i++) {
      code = newCode()
      if (!q.getCode.get(code)) break
    }
    const expiresAt = at + ttlMinutes * 60 * 1000
    q.insertCode.run(code, String(discordId), gamertag, expiresAt)
    return { ok: true, code, display: CODE_PREFIX + code, gamertag, expiresAt }
  }

  // Called for every chat message from the Realm. Returns null when the
  // message has no code, else { ok, reason?, discordId?, xuid?, gamertag? }.
  // `resolveXuid(name)` looks the sender up in the live roster when the
  // packet's own xuid field is empty.
  function redeemFromChat ({ message, senderName, senderXuid }, resolveXuid) {
    const m = CODE_RE.exec(String(message ?? ''))
    if (!m) return null
    const code = m[1].toUpperCase()
    const row = q.getCode.get(code)
    if (!row) return { ok: false, reason: 'unknown_code' }
    if (row.used_at != null) return { ok: false, reason: 'used', discordId: row.discord_id }
    if (row.expires_at < now()) return { ok: false, reason: 'expired', discordId: row.discord_id }
    if (!sameGamertag(senderName, row.claimed_gamertag)) {
      return { ok: false, reason: 'wrong_sender', discordId: row.discord_id }
    }
    const xuid = senderXuid ? String(senderXuid) : resolveXuid?.(senderName) ?? null
    if (!xuid) return { ok: false, reason: 'no_xuid', discordId: row.discord_id }

    return db.transaction(() => {
      const other = getByXuid(xuid)
      if (other && other.discord_id !== row.discord_id) return { ok: false, reason: 'xuid_taken', discordId: row.discord_id }
      if (getByDiscord(row.discord_id)) return { ok: false, reason: 'already_linked', discordId: row.discord_id }
      const used = q.useCode.run(now(), code)
      if (used.changes !== 1) return { ok: false, reason: 'used', discordId: row.discord_id }
      q.insertLink.run(row.discord_id, xuid, senderName, now(), 'chat_code', null)
      return { ok: true, discordId: row.discord_id, xuid, gamertag: senderName }
    })
  }

  // Staff assign: replaces any existing link for that Discord user.
  function assign (discordId, xuid, gamertag, staffId, method = 'staff_assign') {
    return db.transaction(() => {
      const other = getByXuid(xuid)
      if (other && other.discord_id !== String(discordId)) return { ok: false, reason: 'xuid_taken', link: other }
      q.deleteLinkByDiscord.run(String(discordId))
      q.insertLink.run(String(discordId), String(xuid), gamertag, now(), method, staffId ? String(staffId) : null)
      return { ok: true }
    })
  }

  function unlink (discordId) {
    const link = getByDiscord(discordId)
    if (!link) return null
    q.deleteLinkByDiscord.run(String(discordId))
    q.expireCodesFor.run(now(), String(discordId))
    return link
  }

  // Mode B: a claim staff approve. The XUID comes from what the bot has seen
  // in the Realm under that name, if anything yet.
  function fileClaim (discordId, rawGamertag) {
    const gamertag = normalizeGamertag(rawGamertag)
    if (!gamertag) return { ok: false, reason: 'bad_gamertag' }
    if (getByDiscord(discordId)) return { ok: false, reason: 'already_linked' }
    const seen = q.seenByGamertag.get(gamertag)
    const info = q.insertClaim.run(String(discordId), gamertag, seen?.xuid ?? null, now())
    return { ok: true, claimId: Number(info.lastInsertRowid), gamertag, xuid: seen?.xuid ?? null }
  }

  function decideClaim (claimId, approve, staffId) {
    const claim = q.getClaim.get(claimId)
    if (!claim) return { ok: false, reason: 'unknown_claim' }
    if (claim.status !== 'pending') return { ok: false, reason: 'already_decided', claim }
    if (!approve) {
      q.decideClaim.run('rejected', String(staffId), now(), claimId)
      return { ok: true, approved: false, claim }
    }
    const xuid = claim.xuid ?? q.seenByGamertag.get(claim.claimed_gamertag)?.xuid
    if (!xuid) return { ok: false, reason: 'not_seen_yet', claim }
    const res = assign(claim.discord_id, xuid, claim.claimed_gamertag, staffId, 'staff_claim')
    if (!res.ok) return { ...res, claim }
    q.decideClaim.run('approved', String(staffId), now(), claimId)
    return { ok: true, approved: true, claim: { ...claim, xuid } }
  }

  return { startLink, redeemFromChat, assign, unlink, fileClaim, decideClaim, getByDiscord, getByXuid }
}

module.exports = { createLinks, normalizeGamertag, sameGamertag, CODE_RE }

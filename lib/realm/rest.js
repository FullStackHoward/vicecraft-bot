'use strict'

// The ONLY module that touches prismarine-realms (spec section 8 item 2).
// It exposes exactly four calls. Everything that could delete, reset, close
// or re-permission the Realm stays unreachable: the library's Realm objects
// carry methods like that, so they are copied into plain data and never
// returned.
//
// Who may call these (observer as operator, or owner) is decided by spike S4.

const { RealmAPI } = require('prismarine-realms')
const { CURRENT_VERSION } = require('bedrock-protocol/src/options')

function plainPlayers (players) {
  if (!Array.isArray(players)) return null
  // On Bedrock the `uuid` field of a Realm player holds the XUID (spike S6
  // confirms; see docs/spike-findings.md).
  return players.map(p => ({
    xuid: p?.uuid == null ? null : String(p.uuid),
    name: typeof p?.name === 'string' ? p.name : '',
    online: p?.online === true,
    operator: p?.operator === true,
    accepted: p?.accepted === true,
    permission: typeof p?.permission === 'string' ? p.permission : null,
  }))
}

function snapshot (realm) {
  return {
    id: realm.id,
    name: realm.name,
    state: realm.state,
    owner: realm.owner ?? null,
    ownerXuid: realm.ownerUUID == null ? null : String(realm.ownerUUID),
    maxPlayers: realm.maxPlayers,
    clubId: realm.clubId ?? null,
    players: plainPlayers(realm.players),
  }
}

function createRealmRest ({ authflow, realmId }) {
  if (!realmId) throw new Error('REALM_ID is required for Realm REST calls')
  const api = RealmAPI.from(authflow, 'bedrock', { minecraftVersion: CURRENT_VERSION })
  const id = String(realmId)
  const assertXuid = xuid => {
    if (!/^\d{1,20}$/.test(String(xuid))) throw new Error('refusing a Realm call with a malformed XUID')
    return String(xuid)
  }

  return Object.freeze({
    async getRealm () {
      return snapshot(await api.getRealm(id))
    },
    async removePlayer (xuid) {
      await api.removePlayerFromRealm(id, assertXuid(xuid))
    },
    async banPlayer (xuid) {
      await api.banPlayerFromRealm(id, assertXuid(xuid))
    },
    async unbanPlayer (xuid) {
      await api.unbanPlayerFromRealm(id, assertXuid(xuid))
    },
  })
}

module.exports = { createRealmRest, snapshot }

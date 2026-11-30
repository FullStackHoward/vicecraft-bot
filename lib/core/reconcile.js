'use strict'

const { sanitizeName: n } = require('../discord/format')

// Daily reconcile and /mc audit (spec 5.2 "Triggers besides join"): list
// Realm members with no link. Removes them only when SWEEP_REMOVE=true, and
// then still through enforcer.removeNow, so every safety rail applies.

async function reconcile ({ rest, links, enforcer, cfg, staff, actor = 'system' }) {
  const realm = await rest.getRealm()
  if (!Array.isArray(realm.players)) {
    return { ok: false, reason: 'The Realm response had no member list for this credential.' }
  }
  const unlinked = []
  for (const p of realm.players) {
    if (!p.xuid || enforcer.neverAct(p.xuid)) continue
    if (links.getByXuid(p.xuid)) continue
    unlinked.push(p)
  }
  const removed = []
  if (cfg.sweepRemove) {
    for (const p of unlinked) {
      const result = await enforcer.removeNow(p.xuid, p.name, 'reconcile sweep: not linked', actor)
      removed.push({ ...p, result })
      if (result === 'breaker' || result === 'db_unhealthy') break
    }
  }
  const names = unlinked.map(p => n(p.name || p.xuid))
  staff.log(`Reconcile: ${realm.players.length} Realm members, ${unlinked.length} not linked${names.length ? `: ${names.slice(0, 40).join(', ')}${names.length > 40 ? ', ...' : ''}` : ''}.${cfg.sweepRemove ? ` Sweep results: ${removed.map(r => `${n(r.name || r.xuid)}=${r.result}`).join(', ') || 'none'}.` : ''}`)
  return { ok: true, total: realm.players.length, unlinked, removed }
}

module.exports = { reconcile }

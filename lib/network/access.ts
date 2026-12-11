// lib/network/access.ts
// ─────────────────────────────────────────────────────────────
// Network & Nurture — WHO MAY SEE THE NEW NETWORK. One rule, read by both
// sides, so the menu and the server can never disagree:
//
//   · components/BeeHub.jsx    Network is greyed and closed for everyone this
//                              says no to
//   · every app/api/network/*  route answers 403 to everyone this says no to
//                              (13 routes; each asks callerMaySeeNewNetwork)
//
// THE RULE (Kevin, 2026-12-11):
//   · super admins and corporate: everywhere, unconditionally.
//   · everyone else (owner, manager, read-only): only once THEIR OWN location
//     has unlocked Network, which it does when its first Mailchimp sync fully
//     finishes. It never locks again: locations.network_unlocked_at is
//     stamped with the first-sync date and nothing ever clears it, while the
//     first-sync date itself is wiped by disconnect, reconnect and audience
//     switches (lib/mailchimp-connection-write.ts).
//   A location with no network_unlocked_at but a first-sync date also counts:
//   that covers the time before migrations/network_unlocked_at.sql is run and
//   a stamp that did not land. Either date opens it; neither closes it.
//
// WHICH location: the viewer's own. Opening the door says nothing about
// whose records are behind it. lib/network/route-access.ts still keeps an
// owner inside their own location (another location is "not found").
//
// The role and location handed in must be the ones the viewer is ACTING as.
// A super admin viewing as an owner is shown what that owner sees: open at an
// unlocked location, the grey at a locked one.
//
// TWO WAYS TO ASK, ONE ANSWER. maySeeNewNetwork is the rule. The server
// cannot hand it a location row without reading one, so
// callerMaySeeNewNetwork reads the caller's location and then asks
// maySeeNewNetwork; it takes the database client as an argument so this file
// stays importable by the browser.
// ─────────────────────────────────────────────────────────────

/** Roles that see Network at every location, with or without an unlock. Client and server spellings of corporate both. */
export const NETWORK_EVERYWHERE_ROLES: readonly string[] = ['super_admin', 'admin', 'corporate']

/** What the rule needs to know about the viewer's own location. */
export type NetworkLocationState = {
  network_unlocked_at?: string | null
  mailchimp_first_sync_at?: string | null
} | null | undefined

export function locationHasUnlockedNetwork(loc: NetworkLocationState): boolean {
  if (!loc || typeof loc !== 'object') return false
  const set = (v: unknown) => typeof v === 'string' && v.trim() !== ''
  return set(loc.network_unlocked_at) || set(loc.mailchimp_first_sync_at)
}

export function maySeeNewNetwork(role: unknown, ownLocation: NetworkLocationState): boolean {
  if (typeof role !== 'string' || !role) return false
  if (NETWORK_EVERYWHERE_ROLES.includes(role)) return true
  return locationHasUnlockedNetwork(ownLocation)
}

type CallerLike = { role: string; locationId: string | null }

/**
 * The server's way in: reads the caller's own location, then the same rule.
 * Fails closed: no location, a read error or a missing row reads as locked.
 * Until network_unlocked_at exists, the read falls back to the first-sync
 * date alone.
 */
export async function callerMaySeeNewNetwork(caller: CallerLike | null | undefined, db: any): Promise<boolean> {
  if (!caller) return false
  if (NETWORK_EVERYWHERE_ROLES.includes(caller.role)) return true
  if (!caller.locationId) return false
  try {
    let r = await db.from('locations').select('network_unlocked_at, mailchimp_first_sync_at').eq('id', caller.locationId).maybeSingle()
    if (r?.error) r = await db.from('locations').select('mailchimp_first_sync_at').eq('id', caller.locationId).maybeSingle()
    if (r?.error) return false
    return maySeeNewNetwork(caller.role, r?.data || null)
  } catch {
    return false
  }
}

/**
 * The two dates the rule reads, for a set of locations (or every location
 * when no ids are given), keyed by locations.id. For the page that hands the
 * menu its locations. Same fallback as callerMaySeeNewNetwork; a read that
 * fails leaves the map empty, which reads as locked.
 */
export async function loadNetworkUnlockById(db: any, ids?: string[]): Promise<Record<string, { network_unlocked_at: string | null; mailchimp_first_sync_at: string | null }>> {
  const out: Record<string, { network_unlocked_at: string | null; mailchimp_first_sync_at: string | null }> = {}
  const only = (q: any) => (ids ? q.in('id', ids) : q)
  try {
    let r = await only(db.from('locations').select('id, network_unlocked_at, mailchimp_first_sync_at'))
    if (r?.error) r = await only(db.from('locations').select('id, mailchimp_first_sync_at'))
    if (r?.error || !Array.isArray(r?.data)) return out
    for (const row of r.data as any[]) {
      if (!row?.id) continue
      out[row.id] = { network_unlocked_at: row.network_unlocked_at ?? null, mailchimp_first_sync_at: row.mailchimp_first_sync_at ?? null }
    }
  } catch { /* locked */ }
  return out
}

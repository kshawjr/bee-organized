// lib/zip-auto-route.ts
// ─────────────────────────────────────────────────────────────
// FL-368 (12 Dec 2026). A lead whose zip NOBODY claims no longer waits in
// Other for Leslie when one location is plainly the nearest: intake lands it
// there directly, as zip_route=nearest (lib/zip-routing), and it takes the
// ordinary new-lead path from then on — the owner's email, their Slack card,
// the duplicate check at that location, and a drip only where intake already
// starts one (active locations; never onboarding, Kevin 12 Dec: "I don't want
// new leads getting drip").
//
// Why this is safe to do without a person: from 20 Oct to 12 Dec, 245 real
// leads landed in Other under 25 miles from a hive, and Leslie moved 241–242
// of them to exactly the nearest one by hand.
//
// THE RULE (decideAutoRoute is pure; autoRouteUnclaimedZip adds the reads):
//   • only for zip_route=unmatched — a conflict, a not-live claimant, a lookup
//     error, a missing or unreadable zip all stay in Other exactly as before
//   • distance = the lead's zip to the NEAREST ZIP each location claims
//     (lib/zip-proximity). Two clusters: the nearer cluster counts.
//   • candidates: active or onboarding (locationTakesZipLeads). A closed
//     location has released its zips, so it is never measured; it is also
//     skipped by name here, belt and braces. A location whose CLOSE REVIEW has
//     started is skipped explicitly — its zips still route during the review,
//     but nobody should be handed a new lead on their way out.
//   • the nearest under AUTO_ROUTE_MAX_MILES, compared AS SHOWN (whole miles,
//     like the card's 75-mile rule), so a line never says "auto-routed … 25 mi"
//   • …and the second-nearest MORE than AUTO_ROUTE_TIE_MILES further (gap to
//     the tenth of a mile). Within it, it's a judgement call: stays in Other.
//
// WHAT STAYS IN OTHER, each with its own reason (the card says which):
//   too_far          nearest is 25 mi or more        — card unchanged
//   near_tie         second-nearest within 1 mile    — card names the two
//   no_map_point     the zip isn't in zip_coords     — card says so
//   none_measurable  no hive that takes leads could be measured to
//   lookup_failed    a read failed — never route from half a map
// ─────────────────────────────────────────────────────────────

import { supabaseService } from '@/lib/supabase-service'
import { ZIP_FALLBACK_SLUG, locationTakesZipLeads } from '@/lib/zip-routing'
import { nearestLocationsForZip, type ProximityResult } from '@/lib/zip-proximity'
import { isClosedLocation, reviewIsOpen, type CloseRecord } from '@/lib/location-close'

// Kevin's numbers live in lib/zip-auto-route-limits (no imports, so the card
// builder can read them); re-exported here for every other caller.
import { AUTO_ROUTE_MAX_MILES, AUTO_ROUTE_TIE_MILES } from '@/lib/zip-auto-route-limits'
export { AUTO_ROUTE_MAX_MILES, AUTO_ROUTE_TIE_MILES }
// Enough nearest locations that skipping paused / under-review ones still
// leaves the real first and second.
export const AUTO_ROUTE_READ_LIMIT = 60

export type AutoRouteHold = 'too_far' | 'near_tie' | 'no_map_point' | 'none_measurable' | 'lookup_failed'

export type AutoRoutePick = {
  slug: string
  name: string
  // Unrounded, for the rule and the log row.
  miles: number
  // Whole miles, as the Slack line shows them.
  shownMiles: number
  viaZip: string
}

export type AutoRouteDecision =
  | { routed: true; zip: string; to: AutoRoutePick; second: AutoRoutePick | null }
  | { routed: false; zip: string; hold: AutoRouteHold; nearest: AutoRoutePick | null; second: AutoRoutePick | null; error?: string }

const round1 = (n: number) => Math.round(n * 10) / 10

export function decideAutoRoute(zip: string, proximity: ProximityResult, reviewSlugs: Set<string>): AutoRouteDecision {
  const held = (hold: AutoRouteHold, nearest: AutoRoutePick | null = null, second: AutoRoutePick | null = null): AutoRouteDecision =>
    ({ routed: false, zip, hold, nearest, second })

  if (proximity.status === 'unknown_zip') return held('no_map_point')
  if (proximity.status !== 'ok') return held('none_measurable')

  const takers: AutoRoutePick[] = proximity.nearest
    .filter((n) =>
      n.slug !== ZIP_FALLBACK_SLUG &&
      locationTakesZipLeads(n.lifecycle_status) &&
      !isClosedLocation(n.lifecycle_status) &&
      !reviewSlugs.has(n.slug))
    .map((n) => ({ slug: n.slug, name: n.name, miles: n.miles, shownMiles: Math.round(n.miles), viaZip: n.via_zip }))

  const [first, second = null] = takers
  if (!first) return held('none_measurable')
  if (first.shownMiles >= AUTO_ROUTE_MAX_MILES) return held('too_far', first, second)
  if (second && round1(second.miles - first.miles) <= AUTO_ROUTE_TIE_MILES) return held('near_tie', first, second)
  return { routed: true, zip, to: first, second }
}

// Locations whose close review is under way (Close location pressed, Finish
// closing not yet). A failed read THROWS: the caller then holds the lead in
// Other rather than risk handing it to a location on its way out.
export async function readReviewSlugs(): Promise<Set<string>> {
  const { data, error } = await supabaseService
    .from('locations')
    .select('location_id, lifecycle_status, close_record')
    .not('close_record', 'is', null)
  if (error) throw new Error(`locations close_record read failed: ${error.message}`)
  if (!Array.isArray(data)) throw new Error('locations close_record read failed: no rows came back')
  return new Set(
    (data as { location_id: string; lifecycle_status: string | null; close_record: CloseRecord | null }[])
      .filter((l) => reviewIsOpen(l))
      .map((l) => l.location_id),
  )
}

// The live call, for intake. Never throws: any failed read is a hold
// ('lookup_failed') and the lead stays in Other, as it always has.
export async function autoRouteUnclaimedZip(zip: string, leadState?: unknown): Promise<AutoRouteDecision> {
  try {
    const reviewSlugs = await readReviewSlugs()
    const proximity = await nearestLocationsForZip(zip, leadState, AUTO_ROUTE_READ_LIMIT)
    return decideAutoRoute(zip, proximity, reviewSlugs)
  } catch (err: any) {
    console.warn(`[zip-auto-route] held ${zip} in Other: ${err?.message || err}`)
    return { routed: false, zip, hold: 'lookup_failed', nearest: null, second: null, error: err?.message || String(err) }
  }
}

// For the intake log row, beside zip_route=. Names what was measured either
// way, so a held lead can be checked off the row.
export function autoRouteToken(d: AutoRouteDecision | null): string {
  if (!d) return ''
  const pick = (p: AutoRoutePick | null, k: string) => (p ? ` ${k}_loc=${p.slug} ${k}_mi=${round1(p.miles)}` : '')
  if (d.routed) return ` auto_route=nearest${pick(d.to, 'nearest')}${pick(d.second, 'second')}`
  return ` auto_route=held:${d.hold}${pick(d.nearest, 'nearest')}${pick(d.second, 'second')}`
}

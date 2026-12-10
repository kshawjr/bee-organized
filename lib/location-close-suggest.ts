// lib/location-close-suggest.ts
// A closing location's review list (FL-282): each person's suggested
// receiving location, from their zip.
//
// The same map (lib/zip-proximity) and the same builder (lib/route-suggestion
// buildRouteSuggestion) as Other's queue, so a review row and an Other row can
// never disagree about a zip. One difference: the CLOSING location still
// claims its zips during the review, so it is taken out of both the claimants
// and the nearest list first — otherwise every row would suggest the location
// that is shutting down.

import { nearestLocationsForZips, type ProximityResult } from '@/lib/zip-proximity'
import { buildRouteSuggestion, SUGGESTION_READ_LIMIT, type RouteSuggestion } from '@/lib/route-suggestion'

export function withoutLocation(p: ProximityResult, slug: string): ProximityResult {
  if (p.status === 'missing' || p.status === 'malformed') return p
  if (p.status === 'unknown_zip') return { ...p, claimedBy: p.claimedBy.filter((c) => c.slug !== slug) }
  return { ...p, claimedBy: p.claimedBy.filter((c) => c.slug !== slug), nearest: p.nearest.filter((n) => n.slug !== slug) }
}

export async function suggestRoutesForReview(
  people: { id: string; zip: string | null; state: string | null }[],
  closingSlug: string,
): Promise<Map<string, RouteSuggestion>> {
  const out = new Map<string, RouteSuggestion>()
  if (people.length === 0) return out
  const proximity = await nearestLocationsForZips(people.map((p) => ({ zip: p.zip, state: p.state })), SUGGESTION_READ_LIMIT)
  people.forEach((p, i) => {
    out.set(p.id, buildRouteSuggestion({ id: p.id, zip: p.zip, state: p.state }, withoutLocation(proximity[i], closingSlug)))
  })
  return out
}

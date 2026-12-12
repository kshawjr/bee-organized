// @vitest-environment node
// FL-368 — the auto-route rule (lib/zip-auto-route) and its Slack words
// (lib/route-suggestion-slack). Pure where it can be; the two reads are faked.
//
// Pinned:
//   • nearest under 25 mi, second more than 1 mi further → routed there
//   • 25 mi or more (as shown, whole miles) → stays in Other (too_far)
//   • second within 1 mi → stays in Other (near_tie), naming both
//   • a location whose close review has started is never picked
//   • a closed location is never picked; paused and loc_other neither
//   • a zip with no map point → stays in Other (no_map_point)
//   • any failed read → stays in Other (lookup_failed), never throws
//   • the Slack lines: routed, near-tie, no map point, too far
import { describe, it, expect, vi, beforeEach } from 'vitest'

const db = vi.hoisted(() => ({
  locations: { data: [] as any, error: null as any },
}))
vi.mock('@/lib/supabase-service', () => ({
  supabaseService: {
    from: (t: string) => {
      const b: any = {}
      for (const m of ['select', 'not', 'eq', 'in', 'order', 'range']) b[m] = () => b
      b.then = (res: any, rej: any) => Promise.resolve(t === 'locations' ? db.locations : { data: null, error: null }).then(res, rej)
      return b
    },
  },
}))
const prox = vi.hoisted(() => ({ nearestLocationsForZip: vi.fn() }))
vi.mock('@/lib/zip-proximity', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  nearestLocationsForZip: prox.nearestLocationsForZip,
}))

import {
  decideAutoRoute,
  autoRouteUnclaimedZip,
  readReviewSlugs,
  autoRouteToken,
  AUTO_ROUTE_MAX_MILES,
  AUTO_ROUTE_TIE_MILES,
  type AutoRouteDecision,
} from '@/lib/zip-auto-route'
import {
  autoRoutedLine,
  autoRouteHoldLine,
  buildAutoRoutedSlackMessage,
  buildRouteSuggestionSlackMessage,
} from '@/lib/route-suggestion-slack'
import type { RouteSuggestion } from '@/lib/route-suggestion'

const loc = (slug: string, name: string, miles: number, lifecycle_status: string | null = 'active') =>
  ({ slug, name, lifecycle_status, miles, via_zip: `via-${slug}` })
const ok = (...nearest: ReturnType<typeof loc>[]) => ({
  status: 'ok' as const,
  zip: '68310',
  origin: { lat: 40, lng: -96, state: 'NE', states: ['NE'] },
  claimedBy: [],
  nearest,
  stateCheck: 'match' as const,
  leadState: 'NE',
  unmeasuredClaims: 0,
})
const none = new Set<string>()

beforeEach(() => {
  vi.clearAllMocks()
  db.locations = { data: [], error: null }
})

describe('decideAutoRoute — the rule', () => {
  it('uses Kevin\'s numbers: 25 miles, 1 mile', () => {
    expect(AUTO_ROUTE_MAX_MILES).toBe(25)
    expect(AUTO_ROUTE_TIE_MILES).toBe(1)
  })

  it('nearest under 25 mi with the next more than a mile further → routed there', () => {
    const d = decideAutoRoute('68310', ok(loc('loc_lincoln', 'Lincoln', 19.3), loc('loc_omaha', 'Omaha', 48)), none)
    expect(d.routed).toBe(true)
    if (!d.routed) throw new Error('unreachable')
    expect(d.to).toMatchObject({ slug: 'loc_lincoln', shownMiles: 19, viaZip: 'via-loc_lincoln' })
    expect(d.second?.slug).toBe('loc_omaha')
  })

  it('a lone candidate under 25 mi routes (no second to tie with)', () => {
    expect(decideAutoRoute('68310', ok(loc('loc_lincoln', 'Lincoln', 3)), none).routed).toBe(true)
  })

  it('25 mi or more stays in Other — compared as shown, so 24.6 holds and 24.4 routes', () => {
    const at = (m: number) => decideAutoRoute('68310', ok(loc('loc_lincoln', 'Lincoln', m)), none)
    expect(at(24.4).routed).toBe(true)
    expect(at(24.6)).toMatchObject({ routed: false, hold: 'too_far' })
    expect(at(25)).toMatchObject({ routed: false, hold: 'too_far' })
    expect(at(182.3)).toMatchObject({ routed: false, hold: 'too_far', nearest: { slug: 'loc_lincoln' } })
  })

  it('a second-nearest within 1 mile is a near-tie and stays in Other, naming both', () => {
    const d = decideAutoRoute('78745', ok(loc('loc_centralaustin', 'Central Austin', 3.2), loc('loc_swaustin', 'SW Austin', 3.5)), none)
    expect(d).toMatchObject({ routed: false, hold: 'near_tie', nearest: { slug: 'loc_centralaustin' }, second: { slug: 'loc_swaustin' } })
  })

  it('exactly a mile apart is still a tie; 1.1 miles apart routes', () => {
    expect(decideAutoRoute('1', ok(loc('a', 'A', 3), loc('b', 'B', 4)), none)).toMatchObject({ hold: 'near_tie' })
    expect(decideAutoRoute('1', ok(loc('a', 'A', 3), loc('b', 'B', 4.1)), none).routed).toBe(true)
  })

  it('a location whose close review has started is never picked — the next one moves up', () => {
    const d = decideAutoRoute('92651', ok(loc('loc_southorangecounty', 'South Orange County', 0.5, 'onboarding'), loc('loc_sandiego', 'San Diego', 9)), new Set(['loc_southorangecounty']))
    expect(d.routed).toBe(true)
    if (d.routed) expect(d.to.slug).toBe('loc_sandiego')
  })

  it('an under-review location does not count as the tie-breaker either', () => {
    const d = decideAutoRoute('1', ok(loc('a', 'A', 3), loc('closing', 'Closing', 3.4), loc('c', 'C', 12)), new Set(['closing']))
    expect(d.routed).toBe(true)
    if (d.routed) expect(d.second?.slug).toBe('c')
  })

  it('a closed location is never picked, nor paused, nor Other', () => {
    const d = decideAutoRoute('1', ok(
      loc('loc_reno', 'Reno', 1, 'closed'),
      loc('loc_paused', 'Paused', 2, 'paused'),
      loc('loc_other', 'Other', 3, 'onboarding'),
      loc('loc_kc', 'Kansas City', 7),
    ), none)
    expect(d.routed).toBe(true)
    if (d.routed) expect(d.to.slug).toBe('loc_kc')
  })

  it('onboarding locations are candidates (they get the owner email)', () => {
    const d = decideAutoRoute('1', ok(loc('loc_miami', 'Miami', 4, 'onboarding')), none)
    expect(d.routed).toBe(true)
  })

  it('a zip with no map point stays in Other', () => {
    expect(decideAutoRoute('63205', { status: 'unknown_zip', zip: '63205', claimedBy: [] }, none))
      .toMatchObject({ routed: false, hold: 'no_map_point', zip: '63205' })
  })

  it('no hive that takes leads → stays in Other', () => {
    expect(decideAutoRoute('1', ok(), none)).toMatchObject({ routed: false, hold: 'none_measurable' })
    expect(decideAutoRoute('1', ok(loc('loc_reno', 'Reno', 1, 'closed')), none)).toMatchObject({ hold: 'none_measurable' })
  })
})

describe('the reads — review list and failures', () => {
  it('only an OPEN review blocks: started and not finished', async () => {
    db.locations = {
      data: [
        { location_id: 'loc_open', lifecycle_status: 'onboarding', close_record: { review_started_at: '2026-12-12T18:19:37Z' } },
        { location_id: 'loc_done', lifecycle_status: 'closed', close_record: { review_started_at: 'x', closed_at: 'y' } },
        { location_id: 'loc_old', lifecycle_status: 'active', close_record: { earlier: { review_started_at: 'x' } } },
      ],
      error: null,
    }
    expect(Array.from(await readReviewSlugs())).toEqual(['loc_open'])
  })

  it('end to end: a location under review is skipped by the live call', async () => {
    db.locations = { data: [{ location_id: 'loc_soc', lifecycle_status: 'onboarding', close_record: { review_started_at: 'x' } }], error: null }
    prox.nearestLocationsForZip.mockResolvedValue(ok(loc('loc_soc', 'South Orange County', 0, 'onboarding'), loc('loc_sandiego', 'San Diego', 12)))
    const d = await autoRouteUnclaimedZip('92651', 'CA')
    expect(d.routed && d.to.slug).toBe('loc_sandiego')
  })

  it('a failed review read holds the lead in Other — never routes blind', async () => {
    db.locations = { data: null, error: { message: 'boom' } }
    prox.nearestLocationsForZip.mockResolvedValue(ok(loc('loc_kc', 'Kansas City', 2)))
    expect(await autoRouteUnclaimedZip('64108')).toMatchObject({ routed: false, hold: 'lookup_failed' })
  })

  it('a failed map read holds the lead in Other and does not throw', async () => {
    prox.nearestLocationsForZip.mockRejectedValue(new Error('location_zips read short'))
    expect(await autoRouteUnclaimedZip('64108')).toMatchObject({ routed: false, hold: 'lookup_failed', error: 'location_zips read short' })
  })

  it('the log token names what was measured, routed or held', () => {
    const d = decideAutoRoute('1', ok(loc('a', 'A', 3.21), loc('b', 'B', 9)), none)
    expect(autoRouteToken(d)).toBe(' auto_route=nearest nearest_loc=a nearest_mi=3.2 second_loc=b second_mi=9')
    expect(autoRouteToken(decideAutoRoute('1', ok(loc('a', 'A', 30)), none))).toBe(' auto_route=held:too_far nearest_loc=a nearest_mi=30')
    expect(autoRouteToken(null)).toBe('')
  })
})

describe('the Slack words', () => {
  const routed = decideAutoRoute('68310', ok(loc('loc_lincoln', 'Lincoln', 19.3)), none) as Extract<AutoRouteDecision, { routed: true }>
  const lead = { id: 'lead-1', name: 'Jane Doe', email: null, phone: null, project_type: null, request_details: null, preferred_contact: null, city: 'Lincoln', state: 'NE', zip: '68310' }

  it('routed: Kevin\'s line, exactly', () => {
    expect(autoRoutedLine(routed)).toBe('🧭 Auto-routed to *Lincoln*, the nearest hive, 19 mi away. Nobody claims 68310.')
  })

  it('routed card: name and place, the line, Open in Bee Hub only — no Move buttons', () => {
    const msg = buildAutoRoutedSlackMessage({ lead, decision: routed, leadUrl: 'https://hub/clients/lead-1' })
    const blocks = msg.attachments[0].blocks
    expect(blocks[0].text.text).toBe('*Jane Doe*\nLincoln, NE 68310')
    expect(blocks[1].text.text).toBe(autoRoutedLine(routed))
    const buttons = blocks.filter((b: any) => b.type === 'actions').flatMap((b: any) => b.elements)
    expect(buttons.map((b: any) => b.text.text)).toEqual(['Open in Bee Hub'])
    expect(buttons[0].action_id).toBeUndefined()
  })

  it('under a mile reads as words', () => {
    const d = decideAutoRoute('85383', ok(loc('loc_peoria', 'Peoria', 0)), none) as any
    expect(autoRoutedLine(d)).toBe('🧭 Auto-routed to *Peoria*, the nearest hive, less than a mile away. Nobody claims 68310.'.replace('68310', '85383'))
  })

  const suggestion = (over: Partial<RouteSuggestion>): RouteSuggestion => ({
    leadId: 'lead-1', kind: 'nearby', zip: '78745', options: [], highlight: null, noHighlightReason: null,
    showNotInServiceArea: false, stateWarning: null, skipped: [], ...over,
  } as any)
  const suggestText = (msg: any) => msg.attachments[0].blocks.find((b: any) => b.block_id === 'route_suggest').text.text

  it('near-tie card names the two and says it is a judgement call', () => {
    const hold = decideAutoRoute('78745', ok(loc('loc_centralaustin', 'Central Austin', 3.2), loc('loc_swaustin', 'SW Austin', 3.5)), none)
    const msg = buildRouteSuggestionSlackMessage({ lead, leadUrl: null, autoRouteHold: hold, suggestion: suggestion({ noHighlightReason: 'near_tie', options: [
      { slug: 'loc_centralaustin', name: 'Central Austin', lifecycle_status: 'active', miles: 3, label: 'Central Austin · 3 mi', highlighted: false },
      { slug: 'loc_swaustin', name: 'SW Austin', lifecycle_status: 'active', miles: 4, label: 'SW Austin · 4 mi', highlighted: false },
    ] }) })
    expect(suggestText(msg)).toBe('📍 Closest hives to *78745*:\n⚖️ Not auto-routed: *Central Austin* (3.2 mi) and *SW Austin* (3.5 mi) are within a mile of each other. Your call.')
  })

  it('no-map-point card says why, in place of the Census line', () => {
    const hold = decideAutoRoute('63205', { status: 'unknown_zip', zip: '63205', claimedBy: [] }, none)
    const msg = buildRouteSuggestionSlackMessage({ lead, leadUrl: null, autoRouteHold: hold, suggestion: suggestion({ kind: 'unknown_zip', zip: '63205' }) })
    expect(suggestText(msg)).toBe('_Stayed in Other — we have no map point for zip 63205, so no distance could be measured._')
  })

  const opt = (name: string, miles: number, highlighted = false) =>
    ({ slug: `loc_${name}`, name, lifecycle_status: 'active', miles, label: `${name} · ${miles} mi`, highlighted })

  it('too far, 25–75 mi: the card says why — before, it gave no reason at all', () => {
    const hold = decideAutoRoute('11747', ok(loc('loc_northjersey', 'North Jersey', 42.3)), none)
    const msg = buildRouteSuggestionSlackMessage({ lead, leadUrl: null, autoRouteHold: hold, suggestion: suggestion({ zip: '11747', highlight: 'loc_North Jersey', options: [opt('North Jersey', 42, true)] }) })
    expect(suggestText(msg)).toBe('📍 Closest hives to *11747*:\n_Not auto-routed: the nearest hive is 42 mi away, over the 25 mile limit._')
  })

  it('too far, past 75 mi: the reason replaces the card\'s own "nearest is N mi" line, not said twice', () => {
    const hold = decideAutoRoute('89509', ok(loc('loc_sanfrancisco', 'San Francisco', 157.2)), none)
    const msg = buildRouteSuggestionSlackMessage({ lead, leadUrl: null, autoRouteHold: hold, suggestion: suggestion({ zip: '89509', noHighlightReason: 'too_far', showNotInServiceArea: true, options: [opt('San Francisco', 157)] }) })
    expect(suggestText(msg)).toBe('📍 Closest hives to *89509*:\n_Not auto-routed: the nearest hive is 157 mi away, over the 25 mile limit._')
    // the buttons are untouched: Not in our service area is still there
    const ids = msg.attachments[0].blocks.find((b: any) => b.type === 'actions').elements.map((e: any) => e.action_id)
    expect(ids).toContain('route_no_coverage')
  })

  it('a card with no auto-route decision is unchanged (leads that never asked it)', () => {
    const s = suggestion({ noHighlightReason: 'too_far', options: [opt('San Francisco', 157)] })
    expect(suggestText(buildRouteSuggestionSlackMessage({ lead, leadUrl: null, suggestion: s })))
      .toBe('📍 Closest hives to *78745*:\n_The nearest hive is 157 mi away._')
  })

  it('a failed read says so on the card', () => {
    const hold: AutoRouteDecision = { routed: false, zip: '1', hold: 'lookup_failed', nearest: null, second: null }
    expect(autoRouteHoldLine(hold)).toBe("_Not auto-routed: Bee Hub couldn't read the zip map just now._")
  })
})

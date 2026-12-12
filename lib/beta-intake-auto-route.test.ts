// @vitest-environment node
// FL-368 — /api/leads/intake with the auto-route, through the REAL handler.
// The rule itself is pinned in beta-zip-auto-route.test.ts; here its decision
// is supplied, and what intake DOES with it is pinned:
//   • routed → the lead is created AT that location (never in Other), and gets
//     the normal new-lead path: the owner's email, their Slack card, the
//     duplicate check at that location
//   • routed → Other's channel gets the auto-routed card
//   • routed to an ONBOARDING location → no drip (unchanged); ACTIVE → drip
//   • a destination found closed at landing → Other, no auto-routed card
//   • held → Other, and the Other card is told why
//   • only an UNMATCHED zip is ever auto-routed
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => {
  type Resp = { data: any; error: any }
  type Call = { table: string; ops: [string, any[]][] }
  const state = { queue: [] as { table: string; resp: Resp }[], calls: [] as Call[] }
  const reset = () => { state.queue = []; state.calls = [] }
  const enqueue = (table: string, data: any, error: any = null) => state.queue.push({ table, resp: { data, error } })
  const makeBuilder = (table: string) => {
    const idx = state.queue.findIndex(q => q.table === table)
    const resp = idx >= 0 ? state.queue.splice(idx, 1)[0].resp : { data: null, error: null }
    const call: Call = { table, ops: [] }
    state.calls.push(call)
    const b: any = {}
    for (const m of ['select', 'insert', 'update', 'eq', 'or', 'not', 'range', 'ilike', 'is', 'limit', 'order', 'lte', 'in']) {
      b[m] = (...args: any[]) => { call.ops.push([m, args]); return b }
    }
    b.maybeSingle = () => { call.ops.push(['maybeSingle', []]); return Promise.resolve(resp) }
    b.single = () => { call.ops.push(['single', []]); return Promise.resolve(resp) }
    b.then = (res: any, rej: any) => Promise.resolve(resp).then(res, rej)
    return b
  }
  return { state, reset, enqueue, makeBuilder }
})
const m = vi.hoisted(() => ({
  notifyNewLead: vi.fn(async () => ({ sent: true, recipientCount: 1 })),
  notifyNewLeadSlack: vi.fn(async () => ({ ok: true }) as any),
  notifyAutoRoutedSlack: vi.fn(async () => ({ ok: true }) as any),
  applyDripSideEffects: vi.fn(async () => {}),
  autoRouteUnclaimedZip: vi.fn(),
  writeSyncLog: vi.fn(async () => {}),
}))

vi.mock('@/lib/supabase-service', () => ({ supabaseService: { from: (t: string) => h.makeBuilder(t) } }))
vi.mock('@/lib/sync-log', () => ({ writeSyncLog: m.writeSyncLog }))
vi.mock('@/lib/drip-lifecycle', () => ({
  applyDripSideEffects: m.applyDripSideEffects,
  startDripForLead: vi.fn(async () => {}),
  isPastClient: vi.fn(async () => true),
}))
vi.mock('@/lib/drip-send', () => ({ sendDripStep: vi.fn(async () => ({ sent: true })) }))
vi.mock('@/lib/lead-notification-email', () => ({ notifyNewLead: m.notifyNewLead }))
vi.mock('@/lib/slack-bot', () => ({ notifyNewLeadSlack: m.notifyNewLeadSlack, notifyAutoRoutedSlack: m.notifyAutoRoutedSlack }))
vi.mock('@/lib/notification-log', () => ({ logSlackNotification: vi.fn(async () => {}) }))
vi.mock('@/lib/lead-assignment', () => ({ assignIncomingLead: vi.fn(async () => ({ hubUserIds: [], basis: 'none', warnings: [] })) }))
vi.mock('@/lib/engagements', () => ({
  findOpenEngagementForClient: vi.fn(async () => null),
  foundManualEngagement: vi.fn(async () => ({ engagement: { id: 'eng-1' }, created: true })),
}))
vi.mock('@/lib/zip-auto-route', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  autoRouteUnclaimedZip: m.autoRouteUnclaimedZip,
}))

import { POST } from '@/app/api/leads/intake/route'

const OTHER = { id: 'uuid-other', name: 'Other', location_id: 'loc_other', lifecycle_status: 'onboarding' }
const MIAMI = { id: 'uuid-miami', name: 'Miami', location_id: 'loc_miami', lifecycle_status: 'onboarding' }
const KC = { id: 'uuid-kc', name: 'Kansas City', location_id: 'loc_kc', lifecycle_status: 'active' }

const pick = (slug: string, name: string, miles: number) => ({ slug, name, miles, shownMiles: Math.round(miles), viaZip: 'x' })
const routedTo = (l: { location_id: string; name: string }, miles = 4.2, zip = '33139') =>
  ({ routed: true, zip, to: pick(l.location_id, l.name, miles), second: pick('loc_far', 'Far', 30) })

const makeReq = (body: any) => ({
  headers: { get: (k: string) => (k.toLowerCase() === 'x-api-key' ? 'test-key' : null) },
  json: async () => body,
  nextUrl: { origin: 'https://hub.example.com' },
}) as any
const globalLead = (over: any = {}) => ({ full_name: 'Jane Doe', email: 'jane@example.com', phone: '3055550100', zip: '33139', ...over })

const leadInsert = () => {
  const c = h.state.calls.find(c => c.table === 'leads' && c.ops.some(([op]) => op === 'insert'))
  return c?.ops.find(([op]) => op === 'insert')?.[1][0]
}
const lastLog = () => (m.writeSyncLog.mock.calls.at(-1) as any)?.[0]
// Unmatched zip → enqueue location_zips [] first.
const unmatched = () => h.enqueue('location_zips', [])
const freshLeadQueries = () => { h.enqueue('leads', []); h.enqueue('leads', []); h.enqueue('leads', { id: 'lead-new' }) }

beforeEach(() => {
  h.reset()
  vi.clearAllMocks()
  process.env.LEAD_INTAKE_API_KEY = 'test-key'
})

describe('intake — routed to the nearest location', () => {
  it('creates the lead AT that location, never in Other', async () => {
    m.autoRouteUnclaimedZip.mockResolvedValue(routedTo(MIAMI))
    unmatched(); h.enqueue('locations', MIAMI); h.enqueue('locations', OTHER); freshLeadQueries()
    const res = await POST(makeReq(globalLead()))
    expect(res.status).toBe(200)
    expect(m.autoRouteUnclaimedZip).toHaveBeenCalledWith('33139', undefined)
    expect(leadInsert()).toMatchObject({ location_id: 'loc_miami', location_uuid: 'uuid-miami', stage: 'New' })
    expect(lastLog().message).toContain('zip_route=nearest zip_loc=loc_miami')
    expect(lastLog().message).toContain('auto_route=nearest nearest_loc=loc_miami nearest_mi=4.2')
  })

  it('gets the normal new-lead path: owner email, their Slack card, duplicate check there', async () => {
    m.autoRouteUnclaimedZip.mockResolvedValue(routedTo(MIAMI))
    unmatched(); h.enqueue('locations', MIAMI); h.enqueue('locations', OTHER); freshLeadQueries()
    await POST(makeReq(globalLead()))
    expect(m.notifyNewLead).toHaveBeenCalledTimes(1)
    expect((m.notifyNewLead.mock.calls[0] as any)[0].location).toEqual({ id: 'uuid-miami', name: 'Miami' })
    expect(m.notifyNewLeadSlack).toHaveBeenCalledTimes(1)
    expect((m.notifyNewLeadSlack.mock.calls[0] as any)[0]).toMatchObject({ locationId: 'uuid-miami', autoRouteHold: null })
    // the name-only duplicate check runs at the landing location
    const nameCheck = h.state.calls.find(c => c.table === 'leads' && c.ops.some(([op]) => op === 'ilike'))
    expect(nameCheck?.ops).toContainEqual(['eq', ['location_uuid', 'uuid-miami']])
  })

  it('tells Other\'s channel where it went', async () => {
    const d = routedTo(MIAMI)
    m.autoRouteUnclaimedZip.mockResolvedValue(d)
    unmatched(); h.enqueue('locations', MIAMI); h.enqueue('locations', OTHER); freshLeadQueries()
    await POST(makeReq(globalLead()))
    expect(m.notifyAutoRoutedSlack).toHaveBeenCalledTimes(1)
    expect((m.notifyAutoRoutedSlack.mock.calls[0] as any)[0]).toMatchObject({
      otherLocationId: 'uuid-other', decision: d, lead: { id: 'lead-new', name: 'Jane Doe', zip: '33139' },
    })
  })

  it('an ONBOARDING destination starts no drip (unchanged)', async () => {
    m.autoRouteUnclaimedZip.mockResolvedValue(routedTo(MIAMI))
    unmatched(); h.enqueue('locations', MIAMI); h.enqueue('locations', OTHER); freshLeadQueries()
    const body = await (await POST(makeReq(globalLead()))).json()
    expect(m.applyDripSideEffects).not.toHaveBeenCalled()
    expect(body.drip_enrolled).toBe(false)
  })

  it('an ACTIVE destination drips exactly as any new lead there does', async () => {
    m.autoRouteUnclaimedZip.mockResolvedValue(routedTo(KC, 2, '64108'))
    unmatched(); h.enqueue('locations', KC); h.enqueue('locations', OTHER); freshLeadQueries()
    const body = await (await POST(makeReq(globalLead({ zip: '64108' })))).json()
    expect(m.applyDripSideEffects).toHaveBeenCalledTimes(1)
    expect(body.drip_enrolled).toBe(true)
  })

  it('a destination found CLOSED at landing → Other, and no auto-routed card', async () => {
    m.autoRouteUnclaimedZip.mockResolvedValue(routedTo(MIAMI))
    unmatched(); h.enqueue('locations', { ...MIAMI, lifecycle_status: 'closed' }); h.enqueue('locations', OTHER); freshLeadQueries()
    await POST(makeReq(globalLead()))
    expect(leadInsert()).toMatchObject({ location_id: 'loc_other' })
    expect(m.notifyAutoRoutedSlack).not.toHaveBeenCalled()
  })
})

describe('intake — held in Other', () => {
  for (const hold of ['near_tie', 'no_map_point', 'too_far', 'lookup_failed'] as const) {
    it(`${hold}: lands in Other, the Other card is told why, no auto-routed card`, async () => {
      const d = { routed: false, zip: '33139', hold, nearest: null, second: null }
      m.autoRouteUnclaimedZip.mockResolvedValue(d)
      unmatched(); h.enqueue('locations', OTHER); freshLeadQueries()
      const res = await POST(makeReq(globalLead()))
      expect(res.status).toBe(200)
      expect(leadInsert()).toMatchObject({ location_id: 'loc_other' })
      expect((m.notifyNewLeadSlack.mock.calls[0] as any)[0]).toMatchObject({ locationId: 'uuid-other', autoRouteHold: d })
      expect(m.notifyAutoRoutedSlack).not.toHaveBeenCalled()
      expect(lastLog().message).toContain(`zip_route=unmatched zip_loc=loc_other`)
      expect(lastLog().message).toContain(`auto_route=held:${hold}`)
    })
  }
})

describe('intake — only an unmatched zip is auto-routed', () => {
  it('a claimed zip routes by its claim, never asks the auto-route', async () => {
    h.enqueue('location_zips', [{ zip: '64108', location: { location_id: 'loc_kc', lifecycle_status: 'active' } }])
    h.enqueue('locations', KC); h.enqueue('locations', OTHER); freshLeadQueries()
    await POST(makeReq(globalLead({ zip: '64108' })))
    expect(m.autoRouteUnclaimedZip).not.toHaveBeenCalled()
    expect(leadInsert()).toMatchObject({ location_id: 'loc_kc' })
  })

  it('a conflicted zip stays in Other, never asks the auto-route', async () => {
    h.enqueue('location_zips', [
      { zip: '80202', location: { location_id: 'loc_a', lifecycle_status: 'active' } },
      { zip: '80202', location: { location_id: 'loc_b', lifecycle_status: 'active' } },
    ])
    h.enqueue('locations', OTHER); freshLeadQueries()
    await POST(makeReq(globalLead({ zip: '80202' })))
    expect(m.autoRouteUnclaimedZip).not.toHaveBeenCalled()
    expect(leadInsert()).toMatchObject({ location_id: 'loc_other' })
  })

  it('a missing zip never asks the auto-route', async () => {
    h.enqueue('locations', OTHER); freshLeadQueries()
    await POST(makeReq(globalLead({ zip: undefined })))
    expect(m.autoRouteUnclaimedZip).not.toHaveBeenCalled()
  })
})

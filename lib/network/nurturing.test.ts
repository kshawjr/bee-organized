// Slice 7: the Nurturing rule (lib/network/nurturing.ts), its reads
// (lib/network/nurturing-read.ts) and its two routes, against a fake
// database that records every call and refuses every write.
//
// What this file pins (the brief's list, where it can be pinned in code):
//   · the rule, clause by clause, and the SQL built from the same numbers
//   · 18,826 people at one location are read in pages and only one page
//     goes to the browser
//   · nothing here writes: only selects reach the database
//   · the 90 days is one value, and it moves the verdict and the SQL
//   · someone with no email and no phone is listed and flagged
//   · super admins only
//
// The proof that code and SQL agree on every one of the 52 locations was
// run against production (reads only) and is recorded in the slice 7
// report; it cannot run here without production.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  addressLine, assessmentAt, quoteAt, foldActivity, nurturingVerdict, nurturingSql,
  needsContactInfo, searchNurture, sortNurture, nurtureName,
} from './nurturing'

const NOW = new Date('2026-11-20T03:00:00Z')
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86400000).toISOString()
const lead = (over: any = {}) => ({ id: 'L1', created_at: daysAgo(400), archived_at: null, is_junk: false, email: 'a@b.com', phone: null, ...over })
const fold = (a: any[] = [], q: any[] = [], j: any[] = [], c: any[] = []) => foldActivity(a, q, j, c)
const v = (l: any, act = fold()) => nurturingVerdict(l, act)

// Kevin's table (2026-11-28 night), every line, as he confirmed it. A
// "person" here is a website enquiry (import_source 'manual') unless said.
const enquiry = (over: any = {}) => lead({ import_source: 'manual', created_at: daysAgo(10), ...over })
const card = (over: any = {}) => ({ client_id: 'L1', closed_at: null, stage: 'Request', closed_reason: null, ...over })
const inv = (o: any = {}) => foldActivity(o.a || [], o.q || [], o.j || [], o.c || [], o.inbox || {})
const verdict = (l: any, o: any = {}) => nurturingVerdict(l, inv(o))

describe('Nurturing is anyone with nothing in play (Kevin\'s table)', () => {
  it('still in the Inbox: no', () => {
    expect(verdict(enquiry())).toMatchObject({ nurturing: false, why: 'in_inbox' })
  })
  it('sent to Jobber, request still open (an open card): no', () => {
    const sent = { c: [card({ stage: 'Request' })], inbox: { service_requests: [{ lead_id: 'L1', requested_at: daysAgo(9) }] } }
    expect(verdict(enquiry(), sent)).toMatchObject({ nurturing: false, why: 'open_card' })
  })
  it('assessment booked: no — even with no open card', () => {
    const o = { a: [{ lead_id: 'L1', status: 'scheduled', scheduled_at: daysAgo(-3), created_at: daysAgo(5), completed_at: null }] }
    expect(verdict(lead(), o)).toMatchObject({ nurturing: false, why: 'assessment_booked' })
  })
  it('quote out, waiting on an answer: no — sent, awaiting response, changes requested', () => {
    for (const status of ['sent', 'awaiting_response', 'changes_requested']) {
      expect(verdict(lead(), { q: [{ lead_id: 'L1', status, created_at: daysAgo(400), sent_at: daysAgo(400) }] })).toMatchObject({ nurturing: false, why: 'quote_out' })
    }
    // an old quote that was answered does not hold them out
    expect(verdict(lead(), { q: [{ lead_id: 'L1', status: 'approved', created_at: daysAgo(3) }] })).toMatchObject({ nurturing: true })
  })
  it('job in progress: no — and "needs invoicing" (action_required) counts as active (Kevin)', () => {
    for (const status of ['upcoming', 'today', 'late', 'in_progress', 'unscheduled', 'action_required']) {
      expect(verdict(lead(), { j: [{ lead_id: 'L1', status }] })).toMatchObject({ nurturing: false, why: 'active_job' })
    }
  })
  it('job finished: YES — a past client is Nurturing (the 2026-11-26 ruling is reversed)', () => {
    const won = { j: [{ lead_id: 'L1', status: 'completed' }], c: [card({ stage: 'Closed Won', closed_at: daysAgo(20), closed_reason: 'won' })] }
    expect(verdict(lead({ paid_amount: 14341.72, invoice_paid_at: daysAgo(20) }), won)).toMatchObject({ nurturing: true })
    expect(verdict(lead(), { j: [{ lead_id: 'L1', status: 'archived' }] })).toMatchObject({ nurturing: true })
  })
  it('closed lost: YES, straight away — no 30-day wait, no 90 quiet days', () => {
    const lost = { c: [card({ stage: 'Closed Lost', closed_at: daysAgo(0), closed_reason: 'Price too high' })], q: [{ lead_id: 'L1', status: 'archived', created_at: daysAgo(2) }] }
    expect(verdict(enquiry({ created_at: daysAgo(1) }), lost)).toMatchObject({ nurturing: true })
  })
  it('auto-closed after 35 quiet days: yes', () => {
    const auto = { c: [card({ stage: 'Closed Lost', closed_at: daysAgo(0), closed_reason: 'No response' })] }
    expect(verdict(enquiry({ created_at: daysAgo(36) }), auto)).toMatchObject({ nurturing: true })
  })
  it('a past client asks for a new estimate: drops off until that deal is won or lost', () => {
    const before = { j: [{ lead_id: 'L1', status: 'completed' }], c: [card({ stage: 'Closed Won', closed_at: daysAgo(200) })] }
    expect(verdict(lead({ import_source: 'jobber_initial' }), before)).toMatchObject({ nurturing: true })
    const resub = { inbox: { resubmissions: [{ lead_id: 'L1', label: 'Webform resubmission', occurred_at: daysAgo(1) }] } }
    expect(verdict(lead({ import_source: 'jobber_initial' }), { ...before, ...resub })).toMatchObject({ nurturing: false, why: 'in_inbox' })
    const newDeal = { ...before, c: [...before.c, card({ stage: 'Estimate' })] }
    expect(verdict(lead({ import_source: 'jobber_initial' }), newDeal)).toMatchObject({ nurturing: false, why: 'open_card' })
    const lostAgain = { ...before, c: [...before.c, card({ stage: 'Closed Lost', closed_at: daysAgo(0), closed_reason: 'Timing not right' })] }
    expect(verdict(lead({ import_source: 'jobber_initial' }), lostAgain)).toMatchObject({ nurturing: true })
  })
  it('Junk Lead or Duplicate: never, by any route', () => {
    expect(verdict(lead({ is_junk: true }))).toMatchObject({ nurturing: false, why: 'junk' })
    for (const closed_reason of ['Junk Lead', 'duplicate', 'duplicate_card']) {
      expect(verdict(lead(), { c: [card({ stage: 'Closed Lost', closed_at: daysAgo(1), closed_reason })] })).toMatchObject({ nurturing: false, why: 'duplicate' })
    }
    // only the LATEST close decides: a duplicate card closed before a real close does not mark the person
    const c = [card({ stage: 'Closed Lost', closed_at: daysAgo(30), closed_reason: 'duplicate_card' }), card({ stage: 'Closed Lost', closed_at: daysAgo(1), closed_reason: 'No response' })]
    expect(verdict(lead(), { c })).toMatchObject({ nurturing: true })
  })
  it('the 30-day, 90-day and never-had-a-job rules are gone', () => {
    expect(verdict(lead({ import_source: 'jobber_initial', created_at: daysAgo(1) }))).toMatchObject({ nurturing: true })
    expect(verdict(lead(), { a: [{ lead_id: 'L1', status: 'completed', completed_at: daysAgo(2), created_at: daysAgo(9) }] })).toMatchObject({ nurturing: true, lastActivity: { kind: 'assessment' } })
    expect(verdict(lead(), { j: [{ lead_id: 'L1', status: 'completed' }] })).toMatchObject({ nurturing: true })
    expect(nurturingSql()).not.toMatch(/interval '(30|90) days'/)
  })
  it('the Inbox test is the Inbox\'s own: a Network move or a close after the enquiry takes them out of the Inbox', () => {
    expect(verdict(enquiry(), { inbox: { networkMoved: ['L1'] } })).toMatchObject({ nurturing: true })
    expect(verdict(enquiry(), { c: [card({ stage: 'Closed Lost', closed_at: daysAgo(20) })] })).toMatchObject({ nurturing: false, why: 'in_inbox' })
  })
  it('archived (Recycle Bin): out; the transfer queue: out; Test Location: IN', () => {
    expect(verdict(lead({ archived_at: daysAgo(3) }))).toMatchObject({ nurturing: false, why: 'archived' })
    expect(verdict(lead({ location_id: 'loc_other' }))).toMatchObject({ nurturing: false, why: 'excluded_location' })
    expect(verdict(lead({ location_id: 'loc_test' }))).toMatchObject({ nurturing: true })
  })
  it('no email and no phone: STILL IN, flagged', () => {
    expect(verdict(lead({ email: '  ', phone: null }))).toMatchObject({ nurturing: true, needsContactInfo: true })
    expect(needsContactInfo({ email: null, phone: '(303) 555-0100' })).toBe(false)
  })
  it('Nurturing never reads the Mailchimp icon: greyed or not, the same answer', () => {
    expect(verdict(lead({ mailchimp_choice: 'out' }))).toEqual(verdict(lead({ mailchimp_choice: null })))
    expect(readFileSync(join(__dirname, 'nurturing.ts'), 'utf8')).not.toMatch(/mailchimp_choice|nurture_choice\b(?!.*dead)/)
  })
  it('the dates for the last-activity line: assessment = latest of completed, scheduled, created; quote = latest of sent, created; a draft never', () => {
    expect(assessmentAt({ lead_id: 'x', created_at: daysAgo(300), scheduled_at: daysAgo(10), completed_at: daysAgo(200) })).toBe(daysAgo(10))
    expect(quoteAt({ lead_id: 'x', status: 'sent', created_at: daysAgo(10), sent_at: daysAgo(100) })).toBe(daysAgo(10))
    expect(quoteAt({ lead_id: 'x', status: 'draft', created_at: daysAgo(1) })).toBeNull()
  })
  it('the SQL carries every clause the code does, and only reads', () => {
    const s = nurturingSql()
    for (const bit of [/archived_at is null/, /is_junk is not true/, /e\.closed_at is null/, /'completed', 'archived', 'deleted'/, /'sent', 'awaiting_response', 'changes_requested'/,
      /a\.status = 'scheduled' and a\.completed_at is null/, /'Junk Lead', 'duplicate', 'duplicate_card'/, /Webform resubmission/, /interval '60 seconds'/, /p\.is_customer is not true/, /not in \('loc_other'\)/]) expect(s).toMatch(bit)
    expect(s).toMatch(/^with /)
    expect(s).not.toMatch(/\b(insert|update|delete|upsert|alter|drop|create)\b/i)
  })
})

describe('search, sort, names', () => {
  const rows = [
    { id: 'b', name: 'Beth Ames', email: 'beth@x.com', phone: '(215) 555-0101', city: 'Media', zip: '19063', createdAt: daysAgo(100), needsContactInfo: false, lastActivity: null, noMarketing: false },
    { id: 'a', name: 'aaron Zed', email: null, phone: null, city: 'Wayne', zip: '19087', createdAt: daysAgo(50), needsContactInfo: true, lastActivity: { at: daysAgo(200), kind: 'quote' as const }, noMarketing: false },
    { id: 'c', name: 'Cal Moss', email: 'cal@y.com', phone: '610-555-0199', city: null, zip: null, createdAt: daysAgo(900), needsContactInfo: false, lastActivity: { at: daysAgo(100), kind: 'assessment' as const }, noMarketing: false },
  ]
  it('finds by name, email, town, zip and phone digits however they are typed', () => {
    expect(searchNurture(rows, 'beth').map((r) => r.id)).toEqual(['b'])
    expect(searchNurture(rows, 'WAYNE').map((r) => r.id)).toEqual(['a'])
    expect(searchNurture(rows, '19063').map((r) => r.id)).toEqual(['b'])
    expect(searchNurture(rows, '5550199').map((r) => r.id)).toEqual(['c'])
    expect(searchNurture(rows, '(215) 555').map((r) => r.id)).toEqual(['b'])
    expect(searchNurture(rows, 'nobody-here')).toEqual([])
    expect(searchNurture(rows, '   ')).toHaveLength(3)
  })
  it('sorts four ways', () => {
    expect(sortNurture(rows, 'az').map((r) => r.id)).toEqual(['a', 'b', 'c'])
    expect(sortNurture(rows, 'newest').map((r) => r.id)).toEqual(['a', 'b', 'c'])
    expect(sortNurture(rows, 'oldest').map((r) => r.id)).toEqual(['c', 'b', 'a'])
    expect(sortNurture(rows, 'quoted').map((r) => r.id)).toEqual(['c', 'a', 'b'])
  })
  it('stray punctuation at the ends of a name is not shown and does not sort first (found on Philadelphia\'s first page)', () => {
    expect(nurtureName({ name: ', Bernadette Gruszka' })).toBe('Bernadette Gruszka')
    expect(nurtureName({ name: '. Openaker' })).toBe('Openaker')
    expect(nurtureName({ name: "Mary-Kate O'Neil" })).toBe("Mary-Kate O'Neil")
    const r = (id: string, name: string) => ({ id, name: nurtureName({ name }), email: null, phone: null, city: null, zip: null, createdAt: daysAgo(40), needsContactInfo: false, lastActivity: null, noMarketing: false })
    expect(sortNurture([r('1', 'Bob'), r('2', ', Al')], 'az').map((x) => x.id)).toEqual(['2', '1'])
  })
  it('an address never says the town or zip twice (some imports hold the whole line in the street field)', () => {
    expect(addressLine('229 Chatham Way, West Chester, Pennsylvania, 19380', 'West Chester, Pennsylvania 19380', '19380')).toBe('229 Chatham Way, West Chester, Pennsylvania, 19380')
    expect(addressLine('98126', '98126', '98126')).toBe('98126')
    expect(addressLine('12 Elm St', 'Media, PA 19063', '19063')).toBe('12 Elm St, Media, PA 19063')
    expect(addressLine(null, 'Media, PA 19063')).toBe('Media, PA 19063')
    expect(addressLine(null, null)).toBeNull()
  })
  it('a row always has something to call them', () => {
    expect(nurtureName({ name: ' ', first_name: 'Jo', last_name: 'Ray' })).toBe('Jo Ray')
    expect(nurtureName({ name: null, email: 'z@z.z' })).toBe('z@z.z')
    expect(nurtureName({})).toBe('No name')
  })
})

// ── the reads and routes, on a fake database ─────────────────
const h = vi.hoisted(() => ({ state: { calls: [] as any[], tables: {} as Record<string, any[]>, hubUser: null as any, sessionUser: null as any } }))
function builder(table: string) {
  const c: any = { table, op: 'select', filters: [] as any[], range: null as any, head: false, limit: null as any }
  const b: any = {}
  b.select = (_cols: string, opts?: any) => { if (opts?.head) c.head = true; return b }
  for (const op of ['insert', 'update', 'upsert', 'delete']) b[op] = () => { c.op = op; throw new Error(`WRITE ${op} on ${table}`) }
  b.rpc = () => { throw new Error('rpc') }
  b.eq = (k: string, val: any) => { c.filters.push((r: any) => r[k] === val); return b }
  b.is = (k: string, val: any) => { c.filters.push((r: any) => (val === null ? r[k] == null : r[k] === val)); return b }
  b.not = (k: string, op: string, val: any) => { if (op === 'is' && val === true) c.filters.push((r: any) => r[k] !== true); return b }
  b.lt = (k: string, val: any) => { c.filters.push((r: any) => r[k] != null && r[k] < val); return b }
  b.in = (k: string, vals: any[]) => { c.filters.push((r: any) => vals.includes(r[k])); return b }
  b.order = () => b
  b.limit = (n: number) => { c.limit = n; return b }
  b.range = (a: number, z: number) => { c.range = [a, z]; return b }
  const run = () => {
    h.state.calls.push(c)
    if (table === 'hub_users') return { data: h.state.hubUser, error: null }
    let rows = (h.state.tables[table] || []).filter((r) => c.filters.every((f: any) => f(r)))
    rows.sort((x: any, y: any) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
    if (c.head) return { data: null, count: rows.length, error: null }
    if (c.range) rows = rows.slice(c.range[0], c.range[1] + 1)
    if (c.limit != null) rows = rows.slice(0, c.limit)
    return { data: rows, error: null }
  }
  b.maybeSingle = async () => { const r = run(); return { data: (r.data as any[])?.[0] ?? null, error: null } }
  b.single = async () => run()
  b.then = (res: any, rej: any) => Promise.resolve(run()).then(res, rej)
  return b
}
vi.mock('@/lib/supabase-service', () => ({ supabaseService: { from: (t: string) => builder(t) } }))
vi.mock('@/lib/supabase-server', () => ({
  createServerSupabaseClient: async () => ({ auth: { getUser: async () => ({ data: { user: h.state.sessionUser } }) }, from: (t: string) => builder(t) }),
}))

import * as listRoute from '@/app/api/network/nurturing/route'
import * as personRoute from '@/app/api/network/nurturing/[id]/route'
import { clearNurtureCache, loadNurturingList } from './nurturing-read'

const PHILLY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const TEST_LOC = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const QUEUE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const as = (role: string | null) => { h.state.sessionUser = role ? { id: 'me' } : null; h.state.hubUser = role ? { id: 'me', role, location_id: null } : null }
const getList = (qs: string) => listRoute.GET({ nextUrl: new URL(`http://x/api/network/nurturing?${qs}`) } as any)
const pid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`

function seedPhilly(count: number) {
  const leads: any[] = []
  for (let i = 0; i < count; i++) leads.push({ id: pid(i), location_uuid: PHILLY, location_id: 'loc_phillysuburbs', name: `Person ${String(i).padStart(5, '0')}`, email: `p${i}@x.com`, phone: null, created_at: '2025-01-01T00:00:00Z', archived_at: null, is_junk: false })
  return leads
}

beforeEach(() => {
  clearNurtureCache()
  h.state.calls = []
  as('super_admin')
  const leads = [
    ...seedPhilly(30),
    { id: pid(900), location_uuid: PHILLY, location_id: 'loc_phillysuburbs', name: 'No Contact', email: '', phone: null, created_at: '2025-01-01T00:00:00Z', archived_at: null, is_junk: false },
    { id: pid(901), location_uuid: PHILLY, location_id: 'loc_phillysuburbs', name: 'Had Job', email: 'j@x.com', created_at: '2025-01-01T00:00:00Z', archived_at: null, is_junk: false },
    { id: pid(902), location_uuid: PHILLY, location_id: 'loc_phillysuburbs', name: 'Junk', email: 'k@x.com', created_at: '2025-01-01T00:00:00Z', archived_at: null, is_junk: true },
    { id: pid(903), location_uuid: PHILLY, location_id: 'loc_phillysuburbs', name: 'Fresh Quote', email: 'f@x.com', created_at: '2025-01-01T00:00:00Z', archived_at: null, is_junk: null },
    { id: pid(904), location_uuid: OTHER, location_id: 'loc_tulsa', name: 'Elsewhere', email: 'e@x.com', created_at: '2025-01-01T00:00:00Z', archived_at: null, is_junk: false },
  ]
  h.state.tables = {
    locations: [{ id: PHILLY, slug: 'loc_phillysuburbs', name: 'Philadelphia Suburbs' }, { id: OTHER, slug: 'loc_tulsa', name: 'Tulsa' }, { id: TEST_LOC, slug: 'loc_test', name: 'Test Location' }, { id: QUEUE, slug: 'loc_other', name: 'Other' }],
    leads,
    jobs: [{ id: 'j1', lead_id: pid(901), location_id: 'loc_phillysuburbs', status: 'completed' }],
    quotes: [{ id: 'q1', lead_id: pid(903), location_id: 'loc_phillysuburbs', status: 'sent', created_at: new Date().toISOString(), sent_at: null }],
    assessments: [],
    engagements: [],
  }
  h.state.tables.leads.push(
    { id: pid(905), location_uuid: PHILLY, location_id: 'loc_phillysuburbs', name: 'Open Card', email: 'o@x.com', created_at: '2025-01-01T00:00:00Z', archived_at: null, is_junk: false },
    { id: pid(906), location_uuid: PHILLY, location_id: 'loc_phillysuburbs', name: 'Closed Lost', email: 'l@x.com', created_at: '2025-01-01T00:00:00Z', archived_at: null, is_junk: false },
    { id: pid(907), location_uuid: TEST_LOC, location_id: 'loc_test', name: 'Sandbox Sam', email: 's@x.com', created_at: '2025-01-01T00:00:00Z', archived_at: null, is_junk: false },
    { id: pid(908), location_uuid: QUEUE, location_id: 'loc_other', name: 'Queue Quinn', email: 'q@x.com', created_at: '2025-01-01T00:00:00Z', archived_at: null, is_junk: false },
  )
  h.state.tables.engagements.push(
    { id: 'e-open', client_id: pid(905), location_uuid: PHILLY, stage: 'Request', closed_at: null },
    { id: 'e-lost', client_id: pid(906), location_uuid: PHILLY, stage: 'Closed Lost', closed_reason: 'No response', closed_at: '2025-03-01T00:00:00Z' },
  )
})

// Rule 7 (2026-11-20: anyone who paid or has a won card is never Nurturing)
// is GONE (Kevin, 2026-11-28 night): a past client with a finished job IS.
describe('paid, won or had a job: no longer keeps anyone out (2026-11-28)', () => {
  it('paid, an invoice paid, a won card, a finished job: all Nurturing', () => {
    expect(v(lead({ paid_amount: 14341.72 }))).toMatchObject({ nurturing: true })
    expect(v(lead({ paid_amount: null, invoice_paid_at: '2026-08-12T00:00:00Z' }))).toMatchObject({ nurturing: true })
    expect(v(lead(), fold([], [], [{ lead_id: 'L1', status: 'completed' }], [{ client_id: 'L1', closed_at: '2026-08-12T00:00:00Z', stage: 'Closed Won' }]))).toMatchObject({ nurturing: true })
  })
  it('the SQL no longer asks about payments or won cards', () => {
    const s = nurturingSql()
    expect(s).not.toMatch(/paid_amount|invoice_paid_at|stage = 'Closed Won'/)
  })
  it('the list now includes a won, paid client at the location', async () => {
    h.state.tables.engagements.push({ id: 'e-won', client_id: pid(7), location_uuid: PHILLY, stage: 'Closed Won', closed_at: '2026-08-12T00:00:00Z' })
    h.state.tables.leads.find((l) => l.id === pid(8))!.paid_amount = 370
    const j = await (await getList(`location_id=${PHILLY}&size=100`)).json()
    const ids = j.rows.map((r: any) => r.id)
    expect(ids).toContain(pid(7))
    expect(ids).toContain(pid(8))
  })
})

describe('Kevin\'s answers, 2026-11-20', () => {
  it('1. an open card wins: a person with an open engagement is not listed', async () => {
    const j = await (await getList(`location_id=${PHILLY}&size=100`)).json()
    expect(j.rows.map((r: any) => r.name)).not.toContain('Open Card')
    expect(v(lead(), fold([], [], [], [{ client_id: 'L1', closed_at: null }]))).toMatchObject({ nurturing: false, why: 'open_card' })
  })
  it('1. …and comes back when the card closes, Won or Lost', () => {
    expect(v(lead(), fold([], [], [], [{ client_id: 'L1', closed_at: daysAgo(200) }]))).toMatchObject({ nurturing: true })
  })
  it('2. closed as Lost stays in', async () => {
    const j = await (await getList(`location_id=${PHILLY}&size=100`)).json()
    expect(j.rows.map((r: any) => r.name)).toContain('Closed Lost')
  })
  it('3. nobody from the transfer queue is listed, and nothing there is even read; Test Location IS in (Kevin, 2026-11-28)', async () => {
    const t = await (await getList(`location_id=${TEST_LOC}`)).json()
    expect(t).toMatchObject({ excluded: false, total: 1 })
    expect(t.rows.map((r: any) => r.name)).toEqual(['Sandbox Sam'])
    for (const loc of [QUEUE]) {
      h.state.calls = []
      const j = await (await getList(`location_id=${loc}`)).json()
      expect(j).toMatchObject({ excluded: true, total: 0, rows: [], counts: { nurturing: 0 } })
      // slice 8 also reads the tag list; no person and no activity is read
      expect(h.state.calls.map((c) => c.table).sort()).toEqual(['hub_users', 'locations', 'lookups'])
    }
    expect(v(lead({ location_id: 'loc_test' }))).toMatchObject({ nurturing: true })
    expect(v(lead({ location_id: 'loc_other' }))).toMatchObject({ nurturing: false, why: 'excluded_location' })
    expect(v(lead({ location_id: 'loc_tulsa' }))).toMatchObject({ nurturing: true })
  })
  it('the SQL carries both new clauses', () => {
    expect(nurturingSql()).toContain("and f.location_id not in ('loc_other')")
    expect(nurturingSql()).toContain('and not exists (select 1 from engagements e where e.client_id = f.id and e.closed_at is null)')
  })
  it('the person view knows about the open card too', async () => {
    const j = await (await personRoute.GET({} as any, { params: Promise.resolve({ id: pid(905) }) })).json()
    expect(j.verdict).toMatchObject({ nurturing: false, why: 'open_card' })
  })
})

describe('the list route', () => {
  it('lists the Nurturing people at ONE location, flags no-contact, leaves out a quote out, junk and other locations — a finished job is IN', async () => {
    const res = await getList(`location_id=${PHILLY}&size=100`)
    expect(res.status).toBe(200)
    const j = await res.json()
    const names = j.rows.map((r: any) => r.name)
    expect(j.total).toBe(33) // 30 + No Contact + Closed Lost + Had Job (finished, 2026-11-28)
    expect(names).toContain('No Contact')
    expect(names).toContain('Had Job')
    expect(j.rows.find((r: any) => r.name === 'No Contact').needsContactInfo).toBe(true)
    for (const out of ['Junk', 'Fresh Quote', 'Elsewhere', 'Open Card']) expect(names).not.toContain(out)
    expect(j.counts).toEqual({ nurturing: 33, needsContactInfo: 1, hadQuoteOrAssessment: 0 })
    expect(j.quietDays).toBeUndefined()
    expect(j.location).toEqual({ id: PHILLY, name: 'Philadelphia Suburbs' })
  })
  it('the "Needs contact info" filter finds them', async () => {
    const j = await (await getList(`location_id=${PHILLY}&needs_contact=1`)).json()
    expect(j.rows.map((r: any) => r.name)).toEqual(['No Contact'])
    expect(j.total).toBe(1)
  })
  it('reads leads by location_uuid and activity by the location\'s slug, never the other way round', async () => {
    await getList(`location_id=${PHILLY}`)
    const tables = h.state.calls.map((c) => c.table)
    expect(tables).toEqual(expect.arrayContaining(['locations', 'leads', 'assessments', 'quotes', 'jobs']))
    // the location in the other table is never touched
    const j = await (await getList(`location_id=${OTHER}`)).json()
    expect(j.rows.map((r: any) => r.name)).toEqual(['Elsewhere'])
  })
  it('a slug, a missing or a junk location id is refused', async () => {
    expect((await getList('location_id=loc_phillysuburbs')).status).toBe(400)
    expect((await getList('')).status).toBe(400)
    expect((await getList('location_id=cccccccc-cccc-4ccc-8ccc-cccccccccccc')).status).toBe(404)
  })
  // 2026-12-11 (Kevin): corporate sees Network everywhere; owners only once
  // their own location has unlocked it (these seats have none unlocked here).
  it('the Network gate: owner, manager and read-only at a locked location get 403; nobody signed in gets 401', async () => {
    for (const role of ['owner', 'manager', 'lite_user']) {
      as(role)
      expect((await getList(`location_id=${PHILLY}`)).status, role).toBe(403)
      expect((await personRoute.GET({} as any, { params: Promise.resolve({ id: pid(1) }) })).status, role).toBe(403)
    }
    as(null)
    expect((await getList(`location_id=${PHILLY}`)).status).toBe(401)
  })
  it('pages: the page asked for, clamped to the last page, never more rows than the size', async () => {
    const j = await (await getList(`location_id=${PHILLY}&size=10&page=2`)).json()
    expect(j.rows).toHaveLength(10)
    expect(j.page).toBe(2)
    const last = await (await getList(`location_id=${PHILLY}&size=10&page=999`)).json()
    expect(last.page).toBe(3)
    expect(last.rows).toHaveLength(3)
    const odd = await (await getList(`location_id=${PHILLY}&size=7`)).json()
    expect(odd.size).toBe(25)
  })
  it('search with no results answers an empty page, not an error', async () => {
    const j = await (await getList(`location_id=${PHILLY}&q=zzzz`)).json()
    expect(j).toMatchObject({ total: 0, page: 0, rows: [] })
  })
})

describe('18,826 people at one location', () => {
  it('are read in pages of at most 1,000, and only one page is sent', async () => {
    h.state.tables.leads = seedPhilly(18826)
    h.state.tables.jobs = []; h.state.tables.quotes = []; h.state.tables.engagements = []
    const t0 = Date.now()
    const res = await getList(`location_id=${PHILLY}&size=25&page=0`)
    const j = await res.json()
    const ms = Date.now() - t0
    expect(j.total).toBe(18826)
    expect(j.rows).toHaveLength(25)
    expect(j.rows[0].name).toBe('Person 00000')
    const leadReads = h.state.calls.filter((c) => c.table === 'leads' && !c.head)
    expect(leadReads.length).toBe(20) // 19 full pages + the read that finds the end
    for (const c of leadReads) expect(c.range[1] - c.range[0] + 1).toBeLessThanOrEqual(1000)
    expect(JSON.stringify(j).length).toBeLessThan(20_000)
    expect(ms).toBeLessThan(5000)
    // The last page: page 754 of 754 holds the last one person.
    const last = await (await getList(`location_id=${PHILLY}&size=25&page=753`)).json()
    expect(last.rows).toHaveLength(1)
    expect(last.rows[0].name).toBe('Person 18825')
    // …and turning the page did not read 18,826 people again.
    expect(h.state.calls.filter((c) => c.table === 'leads' && !c.head).length).toBe(20)
  })
  it('a person added between the count and the pages is still read', async () => {
    h.state.tables.leads = seedPhilly(1000)
    h.state.tables.jobs = []; h.state.tables.quotes = []; h.state.tables.engagements = []
    const real = h.state.tables.leads
    let counted = false
    const orig = builder
    // the count says 1,000; the pages then find 1,001
    const list = await loadNurturingList({
      from: (t: string) => {
        const b = orig(t)
        if (t === 'leads' && !counted) { counted = true; real.push({ ...real[0], id: pid(99999), name: 'Late Arrival' }) }
        return b
      },
    }, { id: PHILLY, slug: 'loc_phillysuburbs', name: 'P' }, { useCache: false })
    expect(list.rows.map((r) => r.name)).toContain('Late Arrival')
    expect(list.rows).toHaveLength(1001)
  })
})

describe('one person', () => {
  it('opens a lead with its own fields and the rule\'s verdict; of the partner tables it reads only this person\'s own Network move (the Inbox test)', async () => {
    h.state.tables.assessments = [{ id: 'a1', lead_id: pid(1), status: 'completed', created_at: '2025-03-01T00:00:00Z', scheduled_at: '2025-03-02T00:00:00Z', completed_at: '2025-03-02T00:00:00Z' }]
    h.state.tables.quotes.push({ id: 'q2', lead_id: pid(1), status: 'draft', created_at: new Date().toISOString(), total: 900 })
    const res = await personRoute.GET({} as any, { params: Promise.resolve({ id: pid(1) }) })
    const j = await res.json()
    expect(res.status).toBe(200)
    expect(j.person.name).toBe('Person 00001')
    expect(j.verdict).toMatchObject({ nurturing: true, lastActivity: { kind: 'assessment' } })
    expect(j.quotes[0]).toMatchObject({ status: 'draft', counts: false })
    expect(j.quietDays).toBeUndefined()
    expect(h.state.calls.filter((c) => c.table === 'partners')).toHaveLength(1)
    expect(h.state.calls.map((c) => c.table)).not.toContain('partner_tags')
  })
  it('not a uuid: 400; nobody by that id: 404', async () => {
    expect((await personRoute.GET({} as any, { params: Promise.resolve({ id: 'x' }) })).status).toBe(400)
    expect((await personRoute.GET({} as any, { params: Promise.resolve({ id: pid(55555) }) })).status).toBe(404)
  })
})

// Slice 8 (2026-11-20) added writes on purpose: tags and follow-ups, in their
// own files (lib/network/nurturing-actions.ts, the bulk and follow-up routes,
// the screens' buttons), pinned in lib/network/nurturing-actions.test.ts. The
// READS below stay read-only: these files still write nothing.
describe('the reads write nothing', () => {
  it('every database call the routes made was a read', async () => {
    await getList(`location_id=${PHILLY}`)
    await personRoute.GET({} as any, { params: Promise.resolve({ id: pid(1) }) })
    expect(h.state.calls.length).toBeGreaterThan(5)
    expect(h.state.calls.every((c) => c.op === 'select')).toBe(true)
  })
  const FILES = [
    'lib/network/nurturing.ts', 'lib/network/nurturing-read.ts',
    'app/api/network/nurturing/route.ts', 'app/api/network/nurturing/[id]/route.ts',
    'components/network/NetworkTabs.jsx',
  ]
  const code = (f: string) => readFileSync(join(process.cwd(), f), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  it('by fingerprint: no write verb, no database function, no POST/PATCH/DELETE in any slice 7 file', () => {
    for (const f of FILES) {
      const s = code(f)
      expect(s, f).not.toMatch(/\.(insert|update|upsert|delete|rpc)\s*\(/)
      expect(s, f).not.toMatch(/method:\s*['"](POST|PATCH|PUT|DELETE)['"]/i)
    }
  })
  it('the routes export GET and nothing that writes', () => {
    expect(Object.keys(listRoute).filter((k) => /^(GET|POST|PATCH|PUT|DELETE)$/.test(k))).toEqual(['GET'])
    expect(Object.keys(personRoute).filter((k) => /^(GET|POST|PATCH|PUT|DELETE)$/.test(k))).toEqual(['GET'])
  })
  it('no day count decides Nurturing any more: no 30 or 90 in the rule, the reads or the screens (2026-11-28)', () => {
    for (const f of [...FILES, 'components/network/NurturingScreen.jsx', 'components/network/NurtureSheet.jsx']) expect(code(f), f).not.toMatch(/\b(30|90)\b(?!%)|quietDays|QUIET_DAYS|MIN_AGE/)
  })
})

describe('who the Clients band calls Nurturing, and Show more, are untouched', () => {
  // Byte for byte what they were at 8fd6ba7, the tip slice 7 started on: who
  // the band calls Nurturing, and how Show more reaches 18,830 rows, never
  // changed. (The list file itself changes on purpose in slice 9: it hides the
  // band behind the Network gate; lib/network/slice9-band.test.tsx undoes
  // exactly those lines and checks the rest is the same file.)
  const LABEL_NOW = `  // Kevin, 2026-11-28: only the Network tab uses the word "Nurturing". The
  // band keeps its key (the Mailchimp status tag and every caller read the
  // key, not this label); owners see "Not active" here.
  Nurturing:  { label: 'Not active',      styleKey: 'Nurturing' },`
  const LABEL_WAS = `  Nurturing:  { label: 'Nurturing',       styleKey: 'Nurturing' },`
  const sha = (f: string) => {
    let src = readFileSync(join(process.cwd(), f), 'utf8')
    if (f.endsWith('clientStatus.js')) { expect(src.split(LABEL_NOW).length - 1).toBe(1); src = src.replace(LABEL_NOW, LABEL_WAS) }
    return require('node:crypto').createHash('sha256').update(src).digest('hex')
  }
  it.each([
    // clientStatus.js: who the band holds is untouched; only its LABEL changed
    // (2026-11-28, "Not active"), so that one named change is put back first.
    ['components/hive/shared/clientStatus.js', '07b76c1cbba5abed47b4fe22b738d8f14c355ad3b5ae2e625184ba53a14eb0d2'],
    ['app/api/clients/browse/route.ts', '83c87bc084c60b112796f26b0f9fabe71a172106924a00f970c3d3a03ae164ba'],
    ['lib/hub-working-clients.ts', '1f0256023aa65f756c11e86602f46242b848a65e53361abf99cae043cb05a5b1'],
  ])('%s', (f, want) => { expect(sha(f)).toBe(want) })
})

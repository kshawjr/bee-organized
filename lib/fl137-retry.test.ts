// FL-137/135 fix 1 (Kevin, 2026-11-28): a refused "in" is tried again —
// within the limit Kevin approved. One test (or more) per pin:
//   1. a person whose choice is "in" but who was not sent is retried later
//   2. every existing lock still applies on that retry
//   3. a retry that is refused does not loop forever
// plus the limit itself: stops at once for a reason that can't clear up; one
// journey check per location per hour; gives up 30 days after the choice;
// and the waiting list an owner sees.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'

const h = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, updates: [] as Array<{ table: string; patch: any; ids: string[] }> }))
vi.mock('./supabase-service', () => {
  const from = (table: string) => {
    const filters: Array<(r: any) => boolean> = []
    let op = 'select', patch: any = null, head = false, lim = Infinity
    const rows = () => (h.tables[table] || []).filter((r) => filters.every((f) => f(r)))
    const q: any = {
      select: (_c?: string, o?: any) => { if (o?.head) head = true; return q },
      eq: (c: string, v: any) => { filters.push((r) => r[c] === v); return q },
      in: (c: string, v: any[]) => { filters.push((r) => v.includes(r[c])); return q },
      is: (c: string, v: any) => { filters.push((r) => (r[c] ?? null) === v); return q },
      // only the one form the retry uses: "col.is.null,col.eq.value"
      or: (s: string) => {
        const parts = s.split(',').map((p) => p.split('.'))
        filters.push((r) => parts.some(([c, k, v]) => (k === 'is' && v === 'null' ? (r[c] ?? null) === null : k === 'eq' ? r[c] === v : false)))
        return q
      },
      not: () => q, order: () => q, like: () => q, range: () => q,
      limit: (n: number) => { lim = n; return q },
      update: (p: any) => { op = 'update'; patch = p; return q },
      maybeSingle: () => Promise.resolve({ data: rows()[0] ?? null, error: null }),
      single: () => Promise.resolve({ data: rows()[0] ?? null, error: null }),
      then: (ok: any, bad: any) => {
        if (op === 'update') {
          const hit = rows(); for (const r of hit) Object.assign(r, patch)
          h.updates.push({ table, patch, ids: hit.map((r) => r.id) })
          return Promise.resolve({ data: null, error: null }).then(ok, bad)
        }
        if (head) return Promise.resolve({ count: rows().length, error: null }).then(ok, bad)
        return Promise.resolve({ data: rows().slice(0, lim), error: null }).then(ok, bad)
      },
    }
    return q
  }
  return { supabaseService: { from, rpc: async () => ({ data: false, error: null }) } }
})

import { addOneLeadToMailchimp, ADD_ONE_WORDS } from './mailchimp-sync'
import { sendChosenToMailchimp } from './nurture-mailchimp'
import { retryWaiting, listWaiting, markFor, KEEPS_TRYING, STOPS_AT_ONCE, RETRY_BATCH, giveUpAt } from './mailchimp-waiting'
import { refusalWords } from '@/components/hive/shared/MailchimpRefusedDialog'

const TEST_LOC = 'a8fe17f6-fd16-4ed3-8730-550a65d69ad6'
const NOW = new Date('2026-11-28T12:00:00Z').getTime()
const DAY = 86400e3
const HOUR = 3600e3
const iso = (t: number) => new Date(t).toISOString()

const person = (id: string, over: Record<string, any> = {}) => ({
  id, name: `Person ${id}`, email: `${id.toLowerCase()}@example.com`, first_name: 'P', last_name: id, location_uuid: TEST_LOC, location_id: 'loc_test',
  is_junk: false, archived_at: null, marketing_opt_out: false, marketing_unsubscribed_at: null, import_source: 'manual', created_at: iso(NOW - 40 * DAY), jobber_request_id: '123',
  mailchimp_choice: 'in', mailchimp_choice_at: iso(NOW), mailchimp_choice_how: 'closed_lost', mailchimp_status: null, mailchimp_sync_error: null, ...over,
})
function world(people: any[]) {
  h.updates.length = 0
  h.tables = {
    leads: people,
    locations: [{ id: TEST_LOC, location_id: 'loc_test', mailchimp_connected: true, mailchimp_access_token: 'tok-abcdefghijklmnop', mailchimp_server_prefix: 'us1', mailchimp_list_id: 'aud1', mailchimp_sync_live: true, mailchimp_first_sync_at: iso(NOW - DAY) }],
    marketing_unsubscribes: [], mailchimp_refusals: [], engagements: [], touchpoints: [], lead_tags: [], service_requests: [], quotes: [], jobs: [], partners: [],
  }
}
const lead = (id: string) => h.tables.leads.find((r) => r.id === id)

// Mailchimp, faked: the journeys (live or not), and the member reads/adds.
function mailchimp() {
  const s = { live: [] as string[], unreadable: false, flowReads: 0, calls: [] as Array<{ url: string; method: string }> }
  const readFlowsImpl = async () => {
    s.flowReads++
    if (s.unreadable) return { ok: false, reason: 'request_failed', detail: 'x' } as any
    return { ok: true, mustPause: s.live.map((name) => ({ name, status: 'sending', live: true, start: 'signup', startWords: 'when someone signs up' })), tagFlows: [], kevinConditional: [], signupFlows: [], fingerprint: `f:${s.live.join(',')}` } as any
  }
  const fetchImpl = async (url: string, init: any) => {
    s.calls.push({ url, method: init.method })
    if (init.method === 'GET') return { status: 404, text: async () => '{}', headers: { get: () => null } }
    const body = JSON.parse(init.body || '{}')
    return { status: 200, text: async () => JSON.stringify({ new_members: (body.members || []).map((m: any) => ({ email_address: m.email_address })), errors: [] }), headers: { get: () => null } }
  }
  const posts = () => s.calls.filter((c) => c.method === 'POST')
  return { s, posts, deps: (now = NOW) => ({ fetchImpl: fetchImpl as any, readFlowsImpl, loadSuppressed: async () => new Set<string>(), sleep: async () => {}, now: () => now }) }
}

beforeEach(() => { h.tables = {}; h.updates.length = 0 })

describe('1. a person whose choice is "in" but who was not sent is retried later', () => {
  it('refused while a journey is live → marked waiting at once; the journey paused → the next hour sends them', async () => {
    world([person('L1')]); const m = mailchimp()
    m.s.live = ['Welcome new subscribers']
    const first = await sendChosenToMailchimp('L1', TEST_LOC, m.deps())
    expect(first).toMatchObject({ sent: false, outcome: 'signup_flows_live' })
    expect(lead('L1')).toMatchObject({ mailchimp_status: 'waiting', mailchimp_sync_error: 'waiting: signup_flows_live' })
    expect(m.posts()).toEqual([])

    // an hour later, still live: still waiting, still nothing sent
    let r = await retryWaiting(TEST_LOC, m.deps(NOW + HOUR))
    expect(r).toMatchObject({ ok: true, tried: 0, waiting: 1, journeyCheck: 'live' })
    expect(m.posts()).toEqual([])

    // the owner pauses the journey; the next hour sends them — nobody acted again
    m.s.live = []
    r = await retryWaiting(TEST_LOC, m.deps(NOW + 2 * HOUR))
    expect(r).toMatchObject({ ok: true, tried: 1, sent: 1, waiting: 0 })
    expect(m.posts()).toHaveLength(1)
    expect(lead('L1').mailchimp_status).toBe('subscribed') // (this fake Mailchimp has no tag lists, so tags are left pending)

    // and sent is sent: the hour after, nobody is tried
    r = await retryWaiting(TEST_LOC, m.deps(NOW + 3 * HOUR))
    expect(r).toMatchObject({ ok: true, tried: 0, sent: 0, waiting: 0 })
    expect(m.posts()).toHaveLength(1)
  })
  it('Mailchimp unreachable at the owner\'s try → waiting, and sent once it answers', async () => {
    world([person('L1')]); const m = mailchimp()
    m.s.unreadable = true
    // the member read answers, the journeys read does not
    expect(await sendChosenToMailchimp('L1', TEST_LOC, m.deps())).toMatchObject({ outcome: 'mailchimp_unreadable' })
    expect(lead('L1').mailchimp_status).toBe('waiting')
    m.s.unreadable = false
    expect(await retryWaiting(TEST_LOC, m.deps(NOW + HOUR))).toMatchObject({ sent: 1 })
  })
  it('the retry runs every hour, on its own job beside the sweep', () => {
    const crons = JSON.parse(readFileSync('vercel.json', 'utf8')).crons
    expect(crons).toContainEqual({ path: '/api/cron/mailchimp-waiting', schedule: '45 * * * *' })
    const route = readFileSync('app/api/cron/mailchimp-waiting/route.ts', 'utf8')
    expect(route).toContain('const w = await retryWaiting(id)')
    expect(route).toContain("if (!secret) return NextResponse.json({ error: 'cron_secret_not_configured' }, { status: 500 })")
  })
})

describe('the limit: one journey check per location per hour, not per person', () => {
  it('journey live, three waiting → ONE journeys read, nothing else asked of Mailchimp, all three still waiting', async () => {
    world([person('L1', { mailchimp_status: 'waiting' }), person('L2', { mailchimp_status: 'waiting' }), person('L3')])
    const m = mailchimp(); m.s.live = ['Welcome new subscribers']
    const r = await retryWaiting(TEST_LOC, m.deps(NOW + HOUR))
    expect(m.s.flowReads).toBe(1)
    expect(m.s.calls).toEqual([])
    expect(r).toMatchObject({ tried: 0, waiting: 3, journeyCheck: 'live' })
    for (const id of ['L1', 'L2', 'L3']) expect(lead(id)).toMatchObject({ mailchimp_status: 'waiting', mailchimp_sync_error: 'waiting: signup_flows_live' })
  })
  it('the journeys unreadable → ONE read, nobody tried, all waiting', async () => {
    world([person('L1'), person('L2')]); const m = mailchimp(); m.s.unreadable = true
    expect(await retryWaiting(TEST_LOC, m.deps(NOW + HOUR))).toMatchObject({ tried: 0, waiting: 2, journeyCheck: 'unreadable' })
    expect(m.s.flowReads).toBe(1); expect(m.s.calls).toEqual([])
  })
  it('at most 50 people tried per location per hour, oldest choice first', async () => {
    expect(RETRY_BATCH).toBe(50)
    const src = readFileSync('lib/mailchimp-waiting.ts', 'utf8')
    expect(src).toContain(".order('mailchimp_choice_at', { ascending: true }).limit(RETRY_BATCH)")
  })
})

describe('2. every existing lock still applies on the retry', () => {
  const lockCase = async (over: Record<string, any>, outcome: string) => {
    world([person('L1', { mailchimp_status: 'waiting', mailchimp_sync_error: 'waiting: signup_flows_live', ...over })]); const m = mailchimp()
    const r = await retryWaiting(TEST_LOC, m.deps(NOW + HOUR))
    expect(m.posts(), outcome).toEqual([])
    return { r, m }
  }
  it('moved to the Recycle Bin while waiting → not sent, stopped for good', async () => {
    const { r } = await lockCase({ archived_at: iso(NOW) }, 'recycle_bin')
    expect(r).toMatchObject({ tried: 1, sent: 0, stopped: 1 })
    expect(lead('L1')).toMatchObject({ mailchimp_status: 'not_sent', mailchimp_sync_error: 'not_sent: recycle_bin' })
  })
  it('said no to marketing while waiting → not sent, stopped for good', async () => {
    await lockCase({ marketing_unsubscribed_at: iso(NOW) }, 'said_no')
    expect(lead('L1')).toMatchObject({ mailchimp_status: 'not_sent', mailchimp_sync_error: 'not_sent: said_no' })
  })
  it('on the shared no-marketing list → not sent', async () => {
    world([person('L1', { mailchimp_status: 'waiting' })]); const m = mailchimp()
    const d = { ...m.deps(NOW + HOUR), loadSuppressed: async () => new Set(['l1@example.com']) }
    await retryWaiting(TEST_LOC, d)
    expect(m.posts()).toEqual([])
    expect(lead('L1').mailchimp_status).toBe('not_sent')
  })
  it('email removed → not sent, stopped for good', async () => {
    await lockCase({ email: null }, 'no_email')
    expect(lead('L1').mailchimp_sync_error).toBe('not_sent: no_email')
  })
  it('the owner changed their mind (choice now "out") → never picked up again', async () => {
    world([person('L1', { mailchimp_status: 'waiting', mailchimp_choice: 'out' })]); const m = mailchimp()
    expect(await retryWaiting(TEST_LOC, m.deps(NOW + HOUR))).toMatchObject({ tried: 0 })
    expect(m.s.calls).toEqual([]); expect(m.s.flowReads).toBe(0)
  })
  it('a Mailchimp sign-up journey switched on between the location check and the add → still refused (the add reads them again)', async () => {
    world([person('L1', { mailchimp_status: 'waiting' })]); const m = mailchimp()
    let n = 0
    const d = { ...m.deps(NOW + HOUR), readFlowsImpl: async () => { n++; return { ok: true, mustPause: n > 1 ? [{ name: 'Welcome', live: true, start: 'signup' }] : [], tagFlows: [], kevinConditional: [], signupFlows: [], fingerprint: `f${n > 1}` } as any } }
    await retryWaiting(TEST_LOC, d)
    expect(m.posts()).toEqual([])
    expect(lead('L1')).toMatchObject({ mailchimp_status: 'waiting', mailchimp_sync_error: 'waiting: signup_flows_live' })
  })
  it('sending switched off, or set-up not finished → nobody tried against Mailchimp, all still waiting', async () => {
    world([person('L1', { mailchimp_status: 'waiting' })]); h.tables.locations[0].mailchimp_sync_live = false
    let m = mailchimp()
    await retryWaiting(TEST_LOC, m.deps(NOW + HOUR))
    expect(m.s.calls).toEqual([]); expect(m.s.flowReads).toBe(0)
    expect(lead('L1').mailchimp_sync_error).toBe('waiting: sync_not_enabled')
    world([person('L1', { mailchimp_status: 'waiting' })]); h.tables.locations[0].mailchimp_first_sync_at = null
    m = mailchimp()
    await retryWaiting(TEST_LOC, m.deps(NOW + HOUR))
    expect(m.s.calls).toEqual([])
    expect(lead('L1').mailchimp_sync_error).toBe('waiting: setup_not_finished')
  })
  it('the retry sends only through the one-person add, which holds every lock', () => {
    const src = readFileSync('lib/mailchimp-waiting.ts', 'utf8')
    expect(src).toContain('const addOne = deps.addOneImpl || addOneLeadToMailchimp')
    expect(src).not.toMatch(/mcWrite|fetchImpl\(|method:\s*'POST'|syncWebsiteLeadsToMailchimp/)
  })
  it('Mailchimp not open at a location → the retry does nothing there', async () => {
    world([person('L1', { location_uuid: 'e7b05e53-7bd7-48de-a13b-10018c8b1b08' })]); const m = mailchimp()
    expect(await retryWaiting('e7b05e53-7bd7-48de-a13b-10018c8b1b08', m.deps())).toEqual({ ok: false, reason: 'not_open' })
    expect(m.s.calls).toEqual([])
  })
})

describe('3. a refused retry does not loop forever', () => {
  it('a reason that cannot clear up stops at once — at the owner\'s own try — and is never tried again', async () => {
    world([person('L1', { marketing_opt_out: true })]); const m = mailchimp()
    expect(await sendChosenToMailchimp('L1', TEST_LOC, m.deps())).toMatchObject({ outcome: 'said_no' })
    expect(lead('L1').mailchimp_status).toBe('not_sent')
    const tried: string[] = []
    for (let hr = 1; hr <= 5; hr++) await retryWaiting(TEST_LOC, { ...m.deps(NOW + hr * HOUR), addOneImpl: async (id: string) => { tried.push(id); return addOneLeadToMailchimp(id, m.deps()) } } as any)
    expect(tried).toEqual([])
  })
  it('a journey left on: tried hourly up to 30 days after the choice, then given up with the reason — and never again', async () => {
    world([person('L1')]); const m = mailchimp(); m.s.live = ['Welcome new subscribers']
    await sendChosenToMailchimp('L1', TEST_LOC, m.deps())
    let lastWaiting = 0
    for (let hr = 1; hr <= 31 * 24; hr++) {
      const r = await retryWaiting(TEST_LOC, m.deps(NOW + hr * HOUR))
      if (r.ok && r.waiting) lastWaiting = hr
    }
    expect(lastWaiting).toBe(30 * 24 - 1) // the last hour before 30 days
    expect(lead('L1')).toMatchObject({ mailchimp_status: 'gave_up', mailchimp_sync_error: 'gave_up: signup_flows_live' })
    expect(m.posts()).toEqual([])
    // bounded: one journeys read per hour while waiting, none after giving up
    expect(m.s.flowReads).toBeLessThanOrEqual(30 * 24 + 1)
    const before = m.s.flowReads
    const writes = h.updates.length
    for (let hr = 0; hr < 48; hr++) await retryWaiting(TEST_LOC, m.deps(NOW + 40 * DAY + hr * HOUR))
    expect(m.s.flowReads).toBe(before)
    expect(h.updates.length, 'given up is never picked up again, not even to be marked again').toBe(writes)
    m.s.live = [] // even once the journey is paused: given up is given up
    expect(await retryWaiting(TEST_LOC, m.deps(NOW + 41 * DAY))).toMatchObject({ tried: 0 })
    expect(m.posts()).toEqual([])
  })
  it('the owner choosing them again starts a fresh 30 days', async () => {
    world([person('L1', { mailchimp_status: 'gave_up', mailchimp_choice_at: iso(NOW - 40 * DAY) })]); const m = mailchimp()
    h.tables.leads[0].mailchimp_choice_at = iso(NOW) // a new save
    expect(await sendChosenToMailchimp('L1', TEST_LOC, m.deps())).toMatchObject({ sent: true })
  })
  it('every refusal is put on exactly one side: keeps trying, or stops at once', () => {
    const all = Object.keys(ADD_ONE_WORDS).filter((o) => o !== 'added' && o !== 'already_there')
    for (const o of all) expect(KEEPS_TRYING.has(o as any) !== STOPS_AT_ONCE.has(o as any), o).toBe(true)
    // Kevin's two lists, as approved
    for (const o of ['said_no', 'recycle_bin', 'no_email', 'refused', 'held', 'not_chosen']) expect(STOPS_AT_ONCE.has(o as any), o).toBe(true)
    for (const o of ['signup_flows_live', 'mailchimp_unreadable', 'sync_not_enabled', 'setup_not_finished']) expect(KEEPS_TRYING.has(o as any), o).toBe(true)
  })
  it('the marks: waiting until 30 days after the choice, then given up; stops are stops', () => {
    const at = iso(NOW)
    expect(markFor('signup_flows_live', at, NOW + 30 * DAY - 1)).toEqual({ mailchimp_status: 'waiting', mailchimp_sync_error: 'waiting: signup_flows_live' })
    expect(markFor('signup_flows_live', at, NOW + 30 * DAY)).toEqual({ mailchimp_status: 'gave_up', mailchimp_sync_error: 'gave_up: signup_flows_live' })
    expect(markFor('refused', at, NOW)).toEqual({ mailchimp_status: 'not_sent', mailchimp_sync_error: 'not_sent: refused' })
    expect(markFor('added', at, NOW)).toBeNull()
    expect(markFor('already_there', at, NOW)).toBeNull()
    expect(giveUpAt('2026-11-28T12:00:00Z')!.toISOString()).toBe('2026-12-28T12:00:00.000Z')
  })
})

describe('where an owner sees who is waiting', () => {
  it('the list: each person, why, and the day Bee Hub stops trying; given-up people for 30 days; never the Recycle Bin', async () => {
    world([
      person('L1', { name: 'Sophie Stephens', mailchimp_status: 'waiting', mailchimp_sync_error: 'waiting: signup_flows_live' }),
      person('L2', { name: 'Pat Lee', mailchimp_status: 'gave_up', mailchimp_sync_error: 'gave_up: mailchimp_unreadable', mailchimp_choice_at: iso(NOW - 35 * DAY) }),
      person('L3', { name: 'Binned', mailchimp_status: 'waiting', archived_at: iso(NOW) }),
      person('L4', { name: 'Long gone', mailchimp_status: 'gave_up', mailchimp_choice_at: iso(NOW - 70 * DAY) }),
      person('L5', { name: 'Sent', mailchimp_status: 'subscribed' }),
    ])
    const r = await listWaiting(TEST_LOC, { now: () => NOW })
    expect(r.ok).toBe(true)
    const people = (r as any).people
    expect(people.map((p: any) => p.name)).toEqual(['Sophie Stephens', 'Pat Lee'])
    expect(people[0]).toMatchObject({ state: 'waiting', reason: 'signup_flows_live', giveUpAt: '2026-12-28T12:00:00.000Z' })
    expect(people[0].why).toBe('A welcome journey is switched on in Mailchimp, and it would email them. Pause it first.')
    expect(people[1]).toMatchObject({ state: 'gave_up', reason: 'mailchimp_unreadable', why: 'Mailchimp could not be checked just now.' })
  })
  it('the route reads only, behind the same Mailchimp gate', () => {
    const src = readFileSync('app/api/mailchimp/waiting/route.ts', 'utf8')
    expect(src).toContain('resolveMailchimpTarget(supabase, user.id')
    expect(src).not.toMatch(/export async function (POST|PATCH|PUT|DELETE)/)
  })
})

describe('the dialog says Bee Hub will keep trying for 30 days — only when it will', () => {
  it('a live journey: the 30-day line', () => {
    const w = refusalWords({ name: 'Pat Lee', did: 'is in Nurturing', result: { sent: false, outcome: 'signup_flows_live', words: '', flows: ['Welcome'] } })
    expect(w.later).toBe('Bee Hub will keep trying every hour for 30 days and sends them once it can. You can see who is waiting under Settings › Connections › Mailchimp.')
  })
  it('said no, Recycle Bin, refused: no such line (Bee Hub won\'t)', () => {
    for (const outcome of ['said_no', 'recycle_bin', 'refused', 'no_email', 'held']) {
      expect(refusalWords({ name: 'Pat', did: null, result: { sent: false, outcome, words: ADD_ONE_WORDS[outcome as keyof typeof ADD_ONE_WORDS] } }).later, outcome).toBeNull()
    }
  })
})

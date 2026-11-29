// Kevin, 2026-11-28 night: Mailchimp is anyone past the Inbox, the grey icon
// is the only control, and a held-up send is retried within the limit he
// approved. Against a fake database and a fake Mailchimp. One test (or more)
// per pin:
//   · a person with an open quote is in Mailchimp (and not in Nurturing — the
//     Nurturing half is lib/network/nurturing.test.ts)
//   · closed lost from the Inbox goes to Mailchimp
//   · the grey icon removes from Mailchimp only, never from Nurturing
//   · Junk Lead and Duplicate reach neither list by any route
//   · an unsubscribed person is never added back
//   · only locations with the Mailchimp set-up finished are sent from
//   · the retry: stops at once / keeps trying / one journey check per
//     location per hour / gives up 30 days after first held up
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'

const h = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, updates: [] as Array<{ table: string; patch: any; ids: string[] }>, wrap: null as null | ((db: any) => any) }))
vi.mock('./supabase-service', () => {
  const from = (table: string) => {
    const filters: Array<(r: any) => boolean> = []
    let op = 'select', patch: any = null, head = false, lim = Infinity
    const rows = () => (h.tables[table] || []).filter((r) => filters.every((f) => f(r)))
    const one = (c: string, k: string, v: string) => {
      if (k === 'is') return v === 'null' ? (x: any) => (x[c] ?? null) === null : (x: any) => x[c] === (v === 'true')
      if (k === 'eq') return (x: any) => String(x[c]) === v
      if (k === 'neq') return (x: any) => (x[c] ?? null) !== null && String(x[c]) !== v
      if (k === 'in') return (x: any) => v.replace(/^\(|\)$/g, '').split('|').includes(String(x[c]))
      throw new Error(`fake: ${k}`)
    }
    const q: any = {
      select: (_c?: string, o?: any) => { if (o?.head) head = true; return q },
      eq: (c: string, v: any) => { filters.push((r) => r[c] === v); return q },
      neq: (c: string, v: any) => { filters.push((r) => (r[c] ?? null) !== null && r[c] !== v); return q },
      in: (c: string, v: any[]) => { filters.push((r) => v.includes(r[c])); return q },
      is: (c: string, v: any) => { filters.push((r) => (r[c] ?? null) === v); return q },
      not: (c: string, k: string, v: any) => { filters.push((r) => (k === 'is' ? (v === null ? (r[c] ?? null) !== null : r[c] !== v) : true)); return q },
      or: (s: string) => {
        const parts = s.replace(/in\.\(([^)]*)\)/g, (_m, xs) => `in.(${xs.split(',').join('|')})`).split(',').map((p) => { const [c, k, ...v] = p.split('.'); return one(c, k, v.join('.')) })
        filters.push((r) => parts.some((f) => f(r)))
        return q
      },
      order: () => q, like: () => q, range: () => q, ilike: () => q,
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
  const db = { from, rpc: async () => ({ data: false, error: null }) }
  return { get supabaseService() { return h.wrap ? h.wrap(db) : db } }
})

import { addOneLeadToMailchimp, ADD_ONE_WORDS } from './mailchimp-sync'
import { runMailchimpAdds, listWaiting, markFor, KEEPS_TRYING, STOPS_AT_ONCE, NOT_HELD, RETRY_BATCH } from './mailchimp-waiting'
import { greyIcon, lightIcon } from './mailchimp-icon'
import { enforceRealRules } from './db-rules-check'
import { refusalWords } from '@/components/hive/shared/MailchimpRefusedDialog'
import { iconState } from '@/components/hive/shared/mailchimpIconState'

const TEST_LOC = 'a8fe17f6-fd16-4ed3-8730-550a65d69ad6'
const NOW = new Date('2026-11-28T12:00:00Z').getTime()
const DAY = 86400e3
const HOUR = 3600e3
const iso = (t: number) => new Date(t).toISOString()

// Default: a website enquiry sent to Jobber (past the Inbox), never sent to Mailchimp.
const person = (id: string, over: Record<string, any> = {}) => ({
  id, name: `Person ${id}`, email: `${id.toLowerCase()}@example.com`, first_name: 'P', last_name: id, location_uuid: TEST_LOC, location_id: 'loc_test',
  is_junk: false, archived_at: null, marketing_opt_out: false, marketing_unsubscribed_at: null, import_source: 'manual', created_at: iso(NOW - 40 * DAY), jobber_request_id: '123',
  mailchimp_choice: null, mailchimp_choice_at: null, mailchimp_choice_how: null, mailchimp_choice_by: null, mailchimp_status: null, mailchimp_sync_error: null, ...over,
})
function world(people: any[], loc: Record<string, any> = {}) {
  h.updates.length = 0
  h.tables = {
    leads: people,
    locations: [{ id: TEST_LOC, location_id: 'loc_test', mailchimp_connected: true, mailchimp_access_token: 'tok-abcdefghijklmnop', mailchimp_server_prefix: 'us1', mailchimp_list_id: 'aud1', mailchimp_sync_live: true, mailchimp_first_sync_at: iso(NOW - DAY), ...loc }],
    marketing_unsubscribes: [], mailchimp_refusals: [], engagements: [], touchpoints: [], lead_tags: [], service_requests: [], quotes: [], jobs: [], partners: [],
  }
}
const lead = (id: string) => h.tables.leads.find((r) => r.id === id)

// Mailchimp, faked: the journeys, and each member's status by address.
function mailchimp(members: Record<string, string> = {}) {
  const s = { live: [] as string[], unreadable: false, flowReads: 0, calls: [] as Array<{ url: string; method: string; body?: any }>, members: { ...members } }
  const readFlowsImpl = async () => {
    s.flowReads++
    if (s.unreadable) return { ok: false, reason: 'request_failed', detail: 'x' } as any
    return { ok: true, mustPause: s.live.map((name) => ({ name, status: 'sending', live: true, start: 'signup', startWords: 'when someone signs up' })), tagFlows: [], kevinConditional: [], signupFlows: [], fingerprint: `f:${s.live.join(',')}` } as any
  }
  const { createHash } = require('crypto')
  const byHash = (url: string) => Object.keys(s.members).find((e) => url.includes(createHash('md5').update(e).digest('hex')))
  const fetchImpl = async (url: string, init: any) => {
    const body = init.body ? JSON.parse(init.body) : undefined
    s.calls.push({ url, method: init.method, body })
    const ok = (b: any = {}) => ({ status: 200, text: async () => JSON.stringify(b), headers: { get: () => null } })
    if (init.method === 'GET') { const e = byHash(url); return e ? ok({ status: s.members[e] }) : { status: 404, text: async () => '{}', headers: { get: () => null } } }
    if (init.method === 'DELETE') { const e = byHash(url); if (e) s.members[e] = 'archived'; return { status: 204, text: async () => '', headers: { get: () => null } } }
    if (init.method === 'PUT') { const e = byHash(url); if (e) s.members[e] = 'subscribed'; return ok({ status: 'subscribed' }) }
    for (const m of body?.members || []) s.members[String(m.email_address).toLowerCase()] = 'subscribed'
    return ok({ new_members: (body?.members || []).map((m: any) => ({ email_address: m.email_address })), errors: [] })
  }
  const writes = () => s.calls.filter((c) => c.method !== 'GET')
  return { s, writes, deps: (now = NOW) => ({ fetchImpl: fetchImpl as any, readFlowsImpl, loadSuppressed: async () => new Set<string>(), sleep: async () => {}, now: () => now }) }
}
// The Inbox status the hourly run reads: everyone here is past the Inbox unless named.
const statuses = (inInbox: string[] = [], other: Record<string, string> = {}) => async (_db: any, ids: string[]) => Object.fromEntries(ids.map((id) => [id, inInbox.includes(id) ? 'New' : other[id] || 'Nurturing']))

beforeEach(() => { h.tables = {}; h.updates.length = 0; h.wrap = null })

describe('Mailchimp is anyone past the Inbox (the hourly adds)', () => {
  it('closed lost straight from the Inbox: sent (the add is the batch subscribe, update_existing false)', async () => {
    world([person('A', { jobber_request_id: null })]); h.tables.engagements.push({ client_id: 'A', stage: 'Closed Lost', closed_at: iso(NOW - HOUR), closed_reason: 'Price too high' })
    const mc = mailchimp()
    const r = await runMailchimpAdds(TEST_LOC, { ...mc.deps(), statusesImpl: statuses() })
    expect(r).toMatchObject({ ok: true, sent: 1, tried: 1 })
    expect(lead('A').mailchimp_status).toBe('subscribed')
    expect(mc.writes()).toHaveLength(1)
    expect(mc.writes()[0].body.update_existing).toBe(false)
  })
  it('a person with an open quote (Active on the board) IS sent to Mailchimp', async () => {
    world([person('Q')]); h.tables.quotes.push({ lead_id: 'Q', status: 'sent' }); h.tables.engagements.push({ client_id: 'Q', stage: 'Estimate', closed_at: null })
    const mc = mailchimp()
    const r = await runMailchimpAdds(TEST_LOC, { ...mc.deps(), statusesImpl: statuses([], { Q: 'Active' }) })
    expect(r).toMatchObject({ sent: 1 })
  })
  it('still in the Inbox: not sent, not marked, and no 30-day clock starts', async () => {
    world([person('I')])
    const mc = mailchimp()
    const r = await runMailchimpAdds(TEST_LOC, { ...mc.deps(), statusesImpl: statuses(['I']) })
    expect(r).toMatchObject({ ok: true, tried: 0, passedOver: 1 })
    expect(mc.s.calls).toHaveLength(0)
    expect(lead('I').mailchimp_status).toBeNull()
  })
  it('the add itself also refuses anyone still in the Inbox (the live status, read again)', async () => {
    world([person('I2', { jobber_request_id: null })])
    const mc = mailchimp()
    expect((await addOneLeadToMailchimp('I2', mc.deps())).outcome).toBe('still_an_enquiry')
    expect(mc.writes()).toHaveLength(0)
  })
  it('only where the set-up is finished: before that, nothing is read, sent or marked', async () => {
    for (const loc of [{ mailchimp_first_sync_at: null }, { mailchimp_sync_live: false }, { mailchimp_list_id: null }, { mailchimp_connected: false }]) {
      world([person('S')], loc)
      const mc = mailchimp()
      const r = await runMailchimpAdds(TEST_LOC, { ...mc.deps(), statusesImpl: statuses() })
      expect(r).toEqual({ ok: false, reason: 'not_ready' })
      expect(mc.s.calls).toHaveLength(0); expect(mc.s.flowReads).toBe(0)
      expect(h.updates).toHaveLength(0)
    }
  })
  it('a location not open before roll-out is never run (Chattanooga)', async () => {
    world([person('C', { location_uuid: 'e7b05e53-7bd7-48de-a13b-10018c8b1b08' })])
    expect(await runMailchimpAdds('e7b05e53-7bd7-48de-a13b-10018c8b1b08', { ...mailchimp().deps(), statusesImpl: statuses() })).toEqual({ ok: false, reason: 'not_open' })
  })
  it('a greyed icon is never added by the hourly adds — and never marked', async () => {
    world([person('G', { mailchimp_choice: 'out', mailchimp_choice_at: iso(NOW), mailchimp_choice_how: 'icon' })])
    const mc = mailchimp()
    const r = await runMailchimpAdds(TEST_LOC, { ...mc.deps(), statusesImpl: statuses() })
    expect(r).toMatchObject({ looked: 0, tried: 0 })
    expect(mc.s.calls).toHaveLength(0)
    // and the add refuses it on its own, whoever calls it
    expect((await addOneLeadToMailchimp('G', mc.deps())).outcome).toBe('greyed_out')
  })
  it('Junk Lead and Duplicate are never sent, by the hourly adds or the add itself', async () => {
    world([person('J', { is_junk: true }), person('D1'), person('D2'), person('D3')])
    h.tables.engagements.push(
      { client_id: 'D1', stage: 'Closed Lost', closed_at: iso(NOW - DAY), closed_reason: 'Junk Lead' },
      { client_id: 'D2', stage: 'Closed Lost', closed_at: iso(NOW - DAY), closed_reason: 'duplicate' },
      { client_id: 'D3', stage: 'Closed Lost', closed_at: iso(NOW - DAY), closed_reason: 'duplicate_card' },
    )
    const mc = mailchimp()
    const r = await runMailchimpAdds(TEST_LOC, { ...mc.deps(), statusesImpl: statuses() })
    expect(r).toMatchObject({ tried: 0, passedOver: 3 })
    expect(mc.s.calls).toHaveLength(0)
    expect((await addOneLeadToMailchimp('J', mc.deps())).outcome).toBe('recycle_bin')
    for (const id of ['D1', 'D2', 'D3']) expect((await addOneLeadToMailchimp(id, mc.deps())).outcome).toBe('duplicate')
  })
  it('an unsubscribed person is never added back: left exactly as they are, no write to Mailchimp', async () => {
    world([person('U')])
    const mc = mailchimp({ 'u@example.com': 'unsubscribed' })
    const r = await runMailchimpAdds(TEST_LOC, { ...mc.deps(), statusesImpl: statuses() })
    expect(r).toMatchObject({ sent: 1 }) // counted as "already there"
    expect(mc.writes()).toHaveLength(0)
    expect(mc.s.members['u@example.com']).toBe('unsubscribed')
    expect(lead('U').mailchimp_status).toBe('already_in_mailchimp')
    // and the next hour does not look at them again
    expect((await runMailchimpAdds(TEST_LOC, { ...mc.deps(NOW + HOUR), statusesImpl: statuses() })).ok && (await runMailchimpAdds(TEST_LOC, { ...mc.deps(NOW + HOUR), statusesImpl: statuses() }) as any).looked).toBe(0)
  })
  it('said no to marketing in Bee Hub: never looked at', async () => {
    world([person('N1', { marketing_opt_out: true }), person('N2', { marketing_unsubscribed_at: iso(NOW - DAY) })])
    const r = await runMailchimpAdds(TEST_LOC, { ...mailchimp().deps(), statusesImpl: statuses() })
    expect(r).toMatchObject({ looked: 0 })
  })
  it('at most 50 people tried per location per hour', async () => {
    world(Array.from({ length: 80 }, (_, i) => person(`P${i}`)))
    const r = await runMailchimpAdds(TEST_LOC, { ...mailchimp().deps(), statusesImpl: statuses() })
    expect(r).toMatchObject({ tried: RETRY_BATCH, sent: RETRY_BATCH })
  })
})

describe('the retry (Kevin\'s limit)', () => {
  it('a live journey: ONE journey read for the location, everyone waits, Mailchimp is asked nothing else; paused → sent next hour', async () => {
    world([person('A'), person('B'), person('C')])
    const mc = mailchimp(); mc.s.live = ['Welcome series']
    const r1 = await runMailchimpAdds(TEST_LOC, { ...mc.deps(), statusesImpl: statuses() })
    expect(r1).toMatchObject({ waiting: 3, tried: 0, journeyCheck: 'live' })
    expect(mc.s.flowReads).toBe(1); expect(mc.s.calls).toHaveLength(0)
    expect(lead('A')).toMatchObject({ mailchimp_status: 'waiting' })
    expect(lead('A').mailchimp_sync_error).toBe(`waiting: signup_flows_live since ${iso(NOW)}`)
    mc.s.live = []
    const r2 = await runMailchimpAdds(TEST_LOC, { ...mc.deps(NOW + HOUR), statusesImpl: statuses() })
    expect(r2).toMatchObject({ sent: 3 })
    for (const id of ['A', 'B', 'C']) expect(lead(id).mailchimp_status).toBe('subscribed')
  })
  it('the 30 days run from the FIRST hold, not from the latest', async () => {
    world([person('A')])
    const mc = mailchimp(); mc.s.live = ['W']
    await runMailchimpAdds(TEST_LOC, { ...mc.deps(), statusesImpl: statuses() })
    await runMailchimpAdds(TEST_LOC, { ...mc.deps(NOW + 10 * DAY), statusesImpl: statuses() })
    expect(lead('A').mailchimp_sync_error).toContain(`since ${iso(NOW)}`)
  })
  it('31 days, hourly, journey never paused: the last waiting hour is 719, then given up, then nothing more — even once paused', async () => {
    world([person('A')])
    const mc = mailchimp(); mc.s.live = ['W']
    let lastWaiting = -1, gaveUpAt = -1
    for (let hour = 0; hour < 31 * 24; hour++) {
      await runMailchimpAdds(TEST_LOC, { ...mc.deps(NOW + hour * HOUR), statusesImpl: statuses() })
      if (lead('A').mailchimp_status === 'waiting') lastWaiting = hour
      if (lead('A').mailchimp_status === 'gave_up' && gaveUpAt < 0) gaveUpAt = hour
    }
    expect(lastWaiting).toBe(719); expect(gaveUpAt).toBe(720)
    expect(lead('A').mailchimp_sync_error).toBe(`gave_up: signup_flows_live since ${iso(NOW)}`)
    mc.s.live = []; const reads = mc.s.flowReads; h.updates.length = 0
    const r = await runMailchimpAdds(TEST_LOC, { ...mc.deps(NOW + 40 * DAY), statusesImpl: statuses() })
    expect(r).toMatchObject({ looked: 0 })
    expect(mc.s.flowReads).toBe(reads); expect(h.updates).toHaveLength(0); expect(mc.s.calls).toHaveLength(0)
  })
  it('a reason that cannot clear up stops at once and is never tried again (no loop)', async () => {
    world([person('R')])
    const mc = mailchimp()
    const refusing = async () => ({ sent: false, outcome: 'refused' as const, words: ADD_ONE_WORDS.refused })
    await runMailchimpAdds(TEST_LOC, { ...mc.deps(), statusesImpl: statuses(), addOneImpl: refusing as any })
    expect(lead('R')).toMatchObject({ mailchimp_status: 'not_sent', mailchimp_sync_error: 'not_sent: refused' })
    const again = vi.fn(refusing)
    await runMailchimpAdds(TEST_LOC, { ...mc.deps(NOW + HOUR), statusesImpl: statuses(), addOneImpl: again as any })
    expect(again).not.toHaveBeenCalled()
  })
  it('a reason about the location, not the person, marks nothing', async () => {
    for (const o of Array.from(NOT_HELD)) expect(markFor(o, {}, NOW)).toBeNull()
  })
  it('every outcome sits on exactly one side', () => {
    const all = Object.keys(ADD_ONE_WORDS).filter((o) => o !== 'added' && o !== 'already_there')
    for (const o of all) expect([KEEPS_TRYING.has(o as any), STOPS_AT_ONCE.has(o as any), NOT_HELD.has(o as any)].filter(Boolean), o).toHaveLength(1)
  })
  it('the dialog says "will keep trying for 30 days" only for a reason that keeps trying', () => {
    expect(refusalWords({ name: 'Pat', did: null, result: { outcome: 'signup_flows_live', flows: ['W'] } }).later).toMatch(/keep trying every hour for 30 days/)
    for (const o of ['said_no', 'recycle_bin', 'greyed_out', 'duplicate', 'still_an_enquiry', 'setup_not_finished']) expect(refusalWords({ name: 'Pat', did: null, result: { outcome: o, words: (ADD_ONE_WORDS as any)[o] } }).later, o).toBeNull()
  })
  it('the waiting list: who, why, the give-up day; given up shown for 30 days after; never a greyed icon', async () => {
    world([
      person('W', { mailchimp_status: 'waiting', mailchimp_sync_error: `waiting: signup_flows_live since ${iso(NOW - 2 * DAY)}` }),
      person('G', { mailchimp_status: 'gave_up', mailchimp_sync_error: `gave_up: mailchimp_unreadable since ${iso(NOW - 40 * DAY)}` }),
      person('Old', { mailchimp_status: 'gave_up', mailchimp_sync_error: `gave_up: failed since ${iso(NOW - 70 * DAY)}` }),
      person('X', { mailchimp_status: 'waiting', mailchimp_sync_error: `waiting: failed since ${iso(NOW)}`, mailchimp_choice: 'out', mailchimp_choice_at: iso(NOW), mailchimp_choice_how: 'icon' }),
    ])
    const r: any = await listWaiting(TEST_LOC, { now: () => NOW })
    expect(r.people.map((p: any) => p.id)).toEqual(['G', 'W'])
    expect(r.people.find((p: any) => p.id === 'W')).toMatchObject({ state: 'waiting', reason: 'signup_flows_live', giveUpAt: iso(NOW + 28 * DAY) })
    expect(r.people.find((p: any) => p.id === 'W').why).toMatch(/^A welcome journey is switched on/)
  })
})

describe('the grey icon: Mailchimp only, archive and put back', () => {
  it('grey a subscribed person: the choice is saved first, then they are ARCHIVED in Mailchimp (never a permanent delete)', async () => {
    world([person('A', { mailchimp_status: 'subscribed' })])
    const mc = mailchimp({ 'a@example.com': 'subscribed' })
    const r = await greyIcon('A', 'icon', 'u1', mc.deps())
    expect(r).toEqual({ ok: true, archived: true, mailchimp: 'archived' })
    expect(lead('A')).toMatchObject({ mailchimp_choice: 'out', mailchimp_choice_how: 'icon', mailchimp_choice_by: 'u1', mailchimp_status: 'archived_by_bee_hub' })
    expect(mc.writes().map((c) => c.method)).toEqual(['DELETE'])
    expect(mc.s.calls.some((c) => /delete-permanent/.test(c.url))).toBe(false)
  })
  it('grey someone who unsubscribed themselves (or was cleaned): Mailchimp is left alone — their own no stays', async () => {
    for (const status of ['unsubscribed', 'cleaned', 'transactional']) {
      world([person('U')])
      const mc = mailchimp({ 'u@example.com': status })
      expect(await greyIcon('U', 'icon', 'u1', mc.deps())).toEqual({ ok: true, archived: false, mailchimp: 'left_alone' })
      expect(mc.writes()).toHaveLength(0)
      expect(lead('U').mailchimp_choice).toBe('out')
    }
  })
  it('grey where sending is off or not connected: saved in Bee Hub, nothing written to Mailchimp', async () => {
    world([person('A')], { mailchimp_sync_live: false })
    const mc = mailchimp({ 'a@example.com': 'subscribed' })
    expect(await greyIcon('A', 'icon', 'u1', mc.deps())).toMatchObject({ ok: true, mailchimp: 'not_asked' })
    expect(mc.s.calls).toHaveLength(0)
  })
  it('light it again: Bee Hub restores exactly the person it archived (PUT, behind every lock)', async () => {
    world([person('A', { mailchimp_status: 'subscribed' })])
    const mc = mailchimp({ 'a@example.com': 'subscribed' })
    await greyIcon('A', 'icon', 'u1', mc.deps())
    const r: any = await lightIcon('A', { ...mc.deps(), addOneImpl: (id: string, d: any) => addOneLeadToMailchimp(id, { ...mc.deps(), ...d, readFlowsImpl: mc.deps().readFlowsImpl, loadSuppressed: mc.deps().loadSuppressed }) })
    expect(r.mailchimp).toMatchObject({ sent: true, outcome: 'added' })
    expect(mc.s.members['a@example.com']).toBe('subscribed')
    expect(mc.writes().map((c) => c.method)).toEqual(['DELETE', 'PUT'])
    expect(lead('A')).toMatchObject({ mailchimp_choice: null, mailchimp_choice_how: null, mailchimp_status: 'subscribed' })
  })
  it('someone archived by the owner in Mailchimp (not by Bee Hub) is never put back', async () => {
    world([person('O')])
    const mc = mailchimp({ 'o@example.com': 'archived' })
    const r = await addOneLeadToMailchimp('O', mc.deps())
    expect(r.outcome).toBe('already_there')
    expect(mc.writes()).toHaveLength(0)
  })
  it('putting back while a journey is live: waiting (restore kept), then the hourly run restores once paused', async () => {
    world([person('A', { mailchimp_status: 'archived_by_bee_hub', mailchimp_choice: 'out', mailchimp_choice_at: iso(NOW), mailchimp_choice_how: 'icon' })])
    const mc = mailchimp({ 'a@example.com': 'archived' }); mc.s.live = ['W']
    const wrap = { ...mc.deps(), addOneImpl: (id: string) => addOneLeadToMailchimp(id, mc.deps()) }
    const r: any = await lightIcon('A', wrap)
    expect(r.mailchimp.outcome).toBe('signup_flows_live')
    expect(lead('A').mailchimp_status).toBe('waiting_restore')
    mc.s.live = []
    const run = await runMailchimpAdds(TEST_LOC, { ...mc.deps(NOW + HOUR), statusesImpl: statuses() })
    expect(run).toMatchObject({ sent: 1 })
    expect(mc.writes().map((c) => c.method)).toEqual(['PUT'])
    expect(lead('A').mailchimp_status).toBe('subscribed')
  })
  it('the icon\'s face: lit / grey / off', () => {
    expect(iconState({ email: 'a@b.c' })).toMatchObject({ state: 'going', lit: true, canToggle: true })
    expect(iconState({ email: 'a@b.c', mailchimp_status: 'subscribed' })).toMatchObject({ state: 'in', lit: true })
    expect(iconState({ email: 'a@b.c', mailchimp_choice: 'out' })).toMatchObject({ state: 'out', lit: false, canToggle: true })
    expect(iconState({ email: 'a@b.c', marketing_opt_out: true })).toMatchObject({ state: 'said_no', lit: false, canToggle: false })
    expect(iconState({ email: '' })).toMatchObject({ state: 'no_email', canToggle: false })
  })
})

describe('the real database rules', () => {
  it('a grey from the close screen or the Add passes the real rules; from the person\'s own icon it needs mailchimp_choice_how_icon.sql (not run)', async () => {
    for (const [how, ok] of [['closed_lost', true], ['nurturing_add', true], ['icon', false]] as const) {
      world([person('A')], { mailchimp_sync_live: false })
      let refused: any[] = []
      h.wrap = (db) => { const w = enforceRealRules(db); refused = w.refused; return w }
      const r = await greyIcon('A', how, '00000000-0000-4000-8000-000000000001')
      h.wrap = null
      expect(r.ok, how).toBe(ok)
      if (!ok) expect(refused.map((p) => p.rule).join(' ')).toMatch(/mailchimp_choice_how/)
    }
    const sql = readFileSync('migrations/mailchimp_choice_how_icon.sql', 'utf8')
    expect(sql).toMatch(/'nurturing_add', 'icon'\)\)/)
    expect(sql).toMatch(/has already been run/)
  })
  it('lighting the icon (the whole choice cleared, a stop cleared) passes the real rules', async () => {
    world([person('A', { mailchimp_choice: 'out', mailchimp_choice_at: iso(NOW), mailchimp_choice_how: 'closed_lost', mailchimp_status: 'not_sent', mailchimp_sync_error: 'not_sent: refused' })], { mailchimp_sync_live: false })
    let refused: any[] = []
    h.wrap = (db) => { const w = enforceRealRules(db); refused = w.refused; return w }
    const r = await lightIcon('A', { addOneImpl: async () => ({ sent: false, outcome: 'sync_not_enabled', words: '' }) as any })
    h.wrap = null
    expect(r.ok).toBe(true); expect(refused).toEqual([])
    expect(lead('A')).toMatchObject({ mailchimp_choice: null, mailchimp_choice_at: null, mailchimp_status: null })
  })
  it('the hourly adds never write a column outside the three it owns', async () => {
    world([person('A'), person('B')])
    const mc = mailchimp(); mc.s.live = ['W']
    await runMailchimpAdds(TEST_LOC, { ...mc.deps(), statusesImpl: statuses() })
    for (const u of h.updates) expect(Object.keys(u.patch).sort()).toEqual(['mailchimp_status', 'mailchimp_sync_error', 'updated_at'])
  })
})

describe('two status tags, not one (Kevin, 2026-11-28): what they are to us, and where they are now', () => {
  // A Mailchimp that also answers the tag (static segment) calls, and records
  // which tags each address was given.
  function taggingMailchimp() {
    const given: Record<string, string[]> = {}
    const names = new Map<string, string>()
    let n = 0
    const ok = (b: any = {}) => ({ status: 200, text: async () => JSON.stringify(b), headers: { get: () => null } })
    const fetchImpl = async (url: string, init: any) => {
      const body = init.body ? JSON.parse(init.body) : undefined
      if (/\/segments\?/.test(url) && init.method === 'GET') return ok({ segments: [], total_items: 0 })
      if (/\/segments$/.test(url) && init.method === 'POST') { const id = String(++n); names.set(id, body.name); return ok({ id, name: body.name }) }
      const m = /\/segments\/([^/?]+)$/.exec(url)
      if (m && init.method === 'POST') { for (const e of body.members_to_add || []) (given[e] ||= []).push(names.get(decodeURIComponent(m[1]))!); return ok({ members_added: body.members_to_add, errors: [] }) }
      if (init.method === 'GET') return { status: 404, text: async () => '{}', headers: { get: () => null } }
      return ok({ new_members: (body?.members || []).map((x: any) => ({ email_address: x.email_address })), errors: [] })
    }
    const readFlowsImpl = async () => ({ ok: true, mustPause: [], tagFlows: [], kevinConditional: [], signupFlows: [], fingerprint: 'f' }) as any
    return { given, deps: { fetchImpl: fetchImpl as any, readFlowsImpl, loadSuppressed: async () => new Set<string>(), sleep: async () => {}, now: () => NOW } }
  }
  const tagsOf = async (id: string, setup: () => void) => {
    world([person(id, { project_type: null, source: null })]); setup()
    const mc = taggingMailchimp()
    const r = await addOneLeadToMailchimp(id, mc.deps)
    expect(r.outcome, id).toBe('added')
    return mc.given[`${id.toLowerCase()}@example.com`] || []
  }
  it('a past client, job finished, won card: "Client" and "Nurturing"', async () => {
    expect(await tagsOf('W', () => {
      h.tables.engagements.push({ client_id: 'W', stage: 'Closed Won', closed_at: iso(NOW - 30 * DAY), closed_reason: 'won' })
      h.tables.jobs.push({ lead_id: 'W', status: 'completed', created_at: iso(NOW - 40 * DAY) })
      lead('W').paid_amount = 900
    })).toEqual(['Client', 'Nurturing'])
  })
  it('paid before, no won card, a quote out now: "Past client" and "Active"', async () => {
    expect(await tagsOf('P', () => {
      lead('P').paid_amount = 180
      h.tables.quotes.push({ lead_id: 'P', status: 'awaiting_response', created_at: iso(NOW - 2 * DAY) })
    })).toEqual(['Past client', 'Active'])
  })
  it('closed lost straight from the Inbox, never bought: "Never" and "Nurturing"', async () => {
    expect(await tagsOf('L', () => {
      lead('L').jobber_request_id = null
      h.tables.engagements.push({ client_id: 'L', stage: 'Closed Lost', closed_at: iso(NOW - HOUR), closed_reason: 'Price too high' })
    })).toEqual(['Never', 'Nurturing'])
  })
  it('a won client with a new job under way: "Client" and "Active" — the two facts move apart', async () => {
    expect(await tagsOf('A', () => {
      h.tables.engagements.push({ client_id: 'A', stage: 'Closed Won', closed_at: iso(NOW - 300 * DAY), closed_reason: 'won' }, { client_id: 'A', stage: 'Job in Progress', closed_at: null })
      h.tables.jobs.push({ lead_id: 'A', status: 'action_required', created_at: iso(NOW - DAY) })
    })).toEqual(['Client', 'Active'])
  })
  it('never bought, an assessment booked: "Never" and "Active"', async () => {
    expect(await tagsOf('B', () => {
      h.tables.assessments = [{ lead_id: 'B', status: 'scheduled', scheduled_at: iso(NOW + 3 * DAY), completed_at: null, created_at: iso(NOW - DAY) }]
    })).toEqual(['Never', 'Active'])
  })
  it('the old single Clients-status tag is gone', () => {
    const src = readFileSync('lib/mailchimp-sync.ts', 'utf8')
    expect(src).not.toMatch(/clientStatus: status/)
  })
})

import { refreshStatusTags, tagPlan, mergeWants, OLD_STATUS_TAGS } from './mailchimp-tag-refresh'

describe('the tag refresh: both status tags kept current as people move, behind the tag lock', () => {
  // Mailchimp with members' status and tags, and the flows.
  function audience(members: Record<string, { status: string; tags: string[] }>, flows: { tagFlows?: Array<{ name: string; tag: string }>; other?: string[]; unreadable?: boolean } = {}) {
    const { createHash } = require('crypto')
    const byHash = (url: string) => Object.keys(members).find((e) => url.includes(createHash('md5').update(e).digest('hex')))
    const writes: Array<{ email: string; tags: any[] }> = []
    const fetchImpl = async (url: string, init: any) => {
      const e = byHash(url)
      if (init.method === 'GET') return e ? { status: 200, text: async () => JSON.stringify({ status: members[e].status, tags: members[e].tags.map((name, i) => ({ id: i, name })) }) } : { status: 404, text: async () => '{}' }
      if (init.method === 'POST' && /\/tags$/.test(url) && e) {
        const body = JSON.parse(init.body); writes.push({ email: e, tags: body.tags })
        for (const t of body.tags) members[e].tags = t.status === 'active' ? [...members[e].tags, t.name] : members[e].tags.filter((x) => x !== t.name)
        return { status: 204, text: async () => '' }
      }
      throw new Error(`unexpected ${init.method} ${url}`)
    }
    const flow = (name: string, start: string, tag: string | null) => ({ kind: 'journey', id: name, name, status: 'sending', live: true, start, startWords: start, tag, subjects: [] })
    const all = [...(flows.tagFlows || []).map((f) => flow(f.name, 'tag', f.tag)), ...(flows.other || []).map((n) => flow(n, 'other', null))]
    const readFlowsImpl = async () => flows.unreadable ? { ok: false, reason: 'request_failed', detail: 'x' } : ({ ok: true, flows: all, mustPause: all.filter((f) => f.start !== 'tag'), tagFlows: all.filter((f) => f.start === 'tag'), kevinConditional: [], signupFlows: [], fingerprint: 'f' })
    return { members, writes, deps: (want: Record<string, any>, extra: any = {}) => ({ fetchImpl: fetchImpl as any, readFlowsImpl: readFlowsImpl as any, sleep: async () => {}, now: () => NOW, wantImpl: async () => want, ...extra }) }
  }
  const inMc = (id: string, over: any = {}) => person(id, { mailchimp_status: 'subscribed', ...over })

  it('the plan touches only the five status tags', () => {
    expect(tagPlan(['VIP', 'Never', 'Nurturing', 'New', 'Moving'], { buyer: 'Never', stage: 'Active' })).toEqual({ add: ['Active'], remove: ['Nurturing'] })
    expect(tagPlan(['client', 'nurturing'], { buyer: 'Client', stage: 'Nurturing' })).toEqual({ add: [], remove: [] })
    expect(tagPlan([], { buyer: 'Past client', stage: null })).toEqual({ add: ['Past client'], remove: [] })
  })
  it('a status tag that is also their own Bee Hub tag (393 have project type "Client") is never removed', () => {
    expect(tagPlan(['Client', 'Website', 'Attempting'], { buyer: 'Never', stage: 'Nurturing', own: ['Client', 'Website'] })).toEqual({ add: ['Never', 'Nurturing'], remove: [] })
    expect(tagPlan(['Client'], { buyer: 'Never', stage: null, own: [] })).toEqual({ add: ['Never'], remove: ['Client'] })
  })
  it('two records, one address: the strongest fact wins', () => {
    expect(mergeWants([{ buyer: 'Never', stage: 'Nurturing', own: ['VIP'] }, { buyer: 'Client', stage: 'Active', own: ['New'] }])).toEqual({ buyer: 'Client', stage: 'Active', own: ['VIP', 'New'] })
    expect(mergeWants([{ buyer: 'Past client', stage: 'Nurturing' }, { buyer: 'Never', stage: null }])).toEqual({ buyer: 'Past client', stage: 'Nurturing', own: [] })
  })
  it('a person who moved: Nurturing → Active, Never → Client, and the old "New" cleared, in one call; their own tags untouched', async () => {
    world([inMc('A')])
    const mc = audience({ 'a@example.com': { status: 'subscribed', tags: ['VIP', 'Never', 'Nurturing', 'New'] } })
    const r: any = await refreshStatusTags(TEST_LOC, mc.deps({ A: { buyer: 'Client', stage: 'Active', own: ['VIP'] } }))
    expect(mc.writes).toEqual([{ email: 'a@example.com', tags: [{ name: 'Client', status: 'active' }, { name: 'Active', status: 'active' }, { name: 'Never', status: 'inactive' }, { name: 'Nurturing', status: 'inactive' }, { name: 'New', status: 'inactive' }] }])
    expect(mc.members['a@example.com'].tags.sort()).toEqual(['Active', 'Client', 'VIP'])
    expect(r).toMatchObject({ changed: 1, oldStatusTagsSeen: { New: 1 } })
    expect(r.oldCleared.New).toEqual({ add: 0, remove: 1, heldBack: 0 })
    expect(r.perTag).toMatchObject({ Client: { add: 1 }, Active: { add: 1 }, Never: { remove: 1 }, Nurturing: { remove: 1 } })
    expect(lead('A').mailchimp_synced_at).toBe(iso(NOW))
  })
  it('already right: nothing is written', async () => {
    world([inMc('A')])
    const mc = audience({ 'a@example.com': { status: 'subscribed', tags: ['Client', 'Nurturing'] } })
    await refreshStatusTags(TEST_LOC, mc.deps({ A: { buyer: 'Client', stage: 'Nurturing' } }))
    expect(mc.writes).toEqual([])
  })
  it('THE LOCK: a tag that would start a live journey is held back (named), and tried again next hour; removals still happen', async () => {
    world([inMc('A')])
    const mc = audience({ 'a@example.com': { status: 'subscribed', tags: ['Never', 'Nurturing'] } }, { tagFlows: [{ name: 'Win-back series', tag: 'Active' }] })
    const r: any = await refreshStatusTags(TEST_LOC, mc.deps({ A: { buyer: 'Never', stage: 'Active' } }))
    expect(mc.writes).toEqual([{ email: 'a@example.com', tags: [{ name: 'Nurturing', status: 'inactive' }] }])
    expect(r.perTag.Active).toEqual({ add: 0, remove: 0, heldBack: 1 })
    expect(r.heldBackBy).toEqual({ Active: ['Win-back series'] })
  })
  it('a live flow that starts on something Bee Hub cannot name: no tag added or removed at all', async () => {
    world([inMc('A')])
    const mc = audience({ 'a@example.com': { status: 'subscribed', tags: ['Never', 'Nurturing'] } }, { other: ['Enters segment: Hot'] })
    const r: any = await refreshStatusTags(TEST_LOC, mc.deps({ A: { buyer: 'Client', stage: 'Active' } }))
    expect(mc.writes).toEqual([])
    expect(r.blockedBy).toEqual(['Enters segment: Hot'])
    expect(r.perTag.Client.heldBack + r.perTag.Nurturing.heldBack).toBe(2)
  })
  it('flows unreadable: nothing is changed', async () => {
    world([inMc('A')])
    const mc = audience({ 'a@example.com': { status: 'subscribed', tags: [] } }, { unreadable: true })
    expect(await refreshStatusTags(TEST_LOC, mc.deps({ A: { buyer: 'Never', stage: 'Nurturing' } }))).toEqual({ ok: false, reason: 'mailchimp_unreadable' })
    expect(mc.writes).toEqual([])
  })
  it('unsubscribed, cleaned, archived or missing in Mailchimp: left exactly as they are', async () => {
    world([inMc('U'), inMc('C'), inMc('R'), inMc('M')])
    const mc = audience({ 'u@example.com': { status: 'unsubscribed', tags: [] }, 'c@example.com': { status: 'cleaned', tags: [] }, 'r@example.com': { status: 'archived', tags: [] } })
    const w = { buyer: 'Never', stage: 'Nurturing' }
    const r: any = await refreshStatusTags(TEST_LOC, mc.deps({ U: w, C: w, R: w, M: w }))
    expect(mc.writes).toEqual([]); expect(r.leftAlone).toBe(4)
  })
  it('a greyed icon, junk, the Recycle Bin, or someone not in Mailchimp is never looked at', async () => {
    world([inMc('G', { mailchimp_choice: 'out', mailchimp_choice_at: iso(NOW), mailchimp_choice_how: 'icon' }), inMc('J', { is_junk: true }), inMc('B', { archived_at: iso(NOW) }), person('N')])
    const r: any = await refreshStatusTags(TEST_LOC, audience({}).deps({}))
    expect(r.looked).toBe(0)
  })
  it('only where the set-up is finished', async () => {
    world([inMc('A')], { mailchimp_first_sync_at: null })
    const mc = audience({ 'a@example.com': { status: 'subscribed', tags: [] } })
    expect(await refreshStatusTags(TEST_LOC, mc.deps({ A: { buyer: 'Never', stage: 'Nurturing' } }))).toEqual({ ok: false, reason: 'not_ready' })
  })
  it('a dry run reads only: same counts, no Mailchimp write, no Bee Hub write', async () => {
    world([inMc('A')])
    const mc = audience({ 'a@example.com': { status: 'subscribed', tags: ['Never', 'Nurturing'] } })
    const r: any = await refreshStatusTags(TEST_LOC, mc.deps({ A: { buyer: 'Client', stage: 'Active' } }, { dryRun: true }))
    expect(r).toMatchObject({ dryRun: true, changed: 1 })
    expect(r.perTag.Client.add).toBe(1)
    expect(mc.writes).toEqual([]); expect(h.updates).toEqual([])
  })
  it('old single-status tags: exactly New, Attempting, Past, no_contact, spelled as Bee Hub sent them', async () => {
    world([inMc('A')])
    const mc = audience({ 'a@example.com': { status: 'subscribed', tags: ['Never', 'Nurturing', 'Attempting', 'Past', 'no_contact', 'new client', 'NEW', 'Past Clients', 'Moving'] } })
    const r: any = await refreshStatusTags(TEST_LOC, mc.deps({ A: { buyer: 'Never', stage: 'Nurturing', own: ['Moving'] } }))
    expect(mc.writes[0].tags).toEqual([{ name: 'Attempting', status: 'inactive' }, { name: 'Past', status: 'inactive' }, { name: 'no_contact', status: 'inactive' }])
    expect(mc.members['a@example.com'].tags.sort()).toEqual(['Moving', 'NEW', 'Never', 'Nurturing', 'Past Clients', 'new client'])
    expect(r.oldCleared).toMatchObject({ Attempting: { remove: 1 }, Past: { remove: 1 }, no_contact: { remove: 1 }, New: { remove: 0 } })
  })
  it('never an owner\'s tag: the person\'s own Bee Hub tag, project type or source by that name is kept', async () => {
    world([inMc('A')])
    const mc = audience({ 'a@example.com': { status: 'subscribed', tags: ['Never', 'Nurturing', 'New', 'Attempting'] } })
    await refreshStatusTags(TEST_LOC, mc.deps({ A: { buyer: 'Never', stage: 'Nurturing', own: ['new'] } }))
    expect(mc.writes[0].tags).toEqual([{ name: 'Attempting', status: 'inactive' }])
  })
  it('never an owner\'s tag: a tag by that name in Bee Hub\'s own tag list (corporate or this location) keeps it everywhere', async () => {
    world([inMc('A')])
    h.tables.lookups = [{ category: 'tags', label: 'New', location_id: null, is_active: true }, { category: 'tags', label: 'Past', location_id: 'some-other-location', is_active: true }]
    const mc = audience({ 'a@example.com': { status: 'subscribed', tags: ['Never', 'Nurturing', 'New', 'Past'] } })
    const r: any = await refreshStatusTags(TEST_LOC, mc.deps({ A: { buyer: 'Never', stage: 'Nurturing', own: [] } }))
    expect(r.oldKept).toEqual(['New'])
    expect(mc.writes[0].tags).toEqual([{ name: 'Past', status: 'inactive' }]) // another location's "Past" is not this location's tag
  })
  it('through the real loader: a person tagged "New" in Bee Hub keeps "New" in Mailchimp', async () => {
    world([inMc('A'), inMc('B')])
    h.tables.lead_tags = [{ lead_id: 'A', tag_lookup_id: 't-new' }]
    h.tables.lookups = [{ id: 't-new', label: 'New', category: 'legacy', location_id: null }] // not in the tag list, so only A's own tag protects it
    const mc = audience({ 'a@example.com': { status: 'subscribed', tags: ['Never', 'Nurturing', 'New'] }, 'b@example.com': { status: 'subscribed', tags: ['Never', 'Nurturing', 'New'] } })
    const d: any = mc.deps({}); delete d.wantImpl
    await refreshStatusTags(TEST_LOC, d)
    expect(mc.members['a@example.com'].tags).toContain('New')
    expect(mc.members['b@example.com'].tags).not.toContain('New')
  })
  it('old tags are behind the same lock: a live flow Bee Hub cannot name stops their clearing too', async () => {
    world([inMc('A')])
    const mc = audience({ 'a@example.com': { status: 'subscribed', tags: ['Never', 'Nurturing', 'Attempting'] } }, { other: ['Enters segment: Hot'] })
    const r: any = await refreshStatusTags(TEST_LOC, mc.deps({ A: { buyer: 'Never', stage: 'Nurturing', own: [] } }))
    expect(mc.writes).toEqual([])
    expect(r.oldCleared.Attempting).toEqual({ add: 0, remove: 0, heldBack: 1 })
  })
  it('the old list is every value the single tag ever sent, minus the three the new tags reuse', () => {
    expect([...OLD_STATUS_TAGS, 'Nurturing', 'Active', 'Client'].sort()).toEqual(['Active', 'Attempting', 'Client', 'New', 'Nurturing', 'Past', 'no_contact'].sort())
  })
  it('the hourly job runs it after the adds', () => {
    const src = readFileSync('app/api/cron/mailchimp-adds/route.ts', 'utf8')
    expect(src.indexOf('runMailchimpAdds(id)')).toBeLessThan(src.indexOf('refreshStatusTags(id)'))
  })
})

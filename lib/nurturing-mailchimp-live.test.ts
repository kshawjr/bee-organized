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
import { listWaiting, markFor, KEEPS_TRYING, STOPS_AT_ONCE, NOT_HELD } from './mailchimp-waiting'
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

// The hourly adds' tests went with them (Kevin, 2026-11-29): who belongs, the
// journey lock and the retry are tested on the live sync, lib/mailchimp-live.test.ts.

describe('the retry (Kevin\'s limit)', () => {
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
  it('grey where Mailchimp is not connected: saved in Bee Hub, nothing written to Mailchimp', async () => {
    world([person('A')], { mailchimp_connected: false })
    const mc = mailchimp({ 'a@example.com': 'subscribed' })
    expect(await greyIcon('A', 'icon', 'u1', mc.deps())).toMatchObject({ ok: true, mailchimp: 'not_asked' })
    expect(mc.s.calls).toHaveLength(0)
  })
  it('2026-12-14: Kevin\'s old switch off no longer stops the grey reaching Mailchimp at a roll-out location', async () => {
    world([person('A', { mailchimp_status: 'subscribed' })], { mailchimp_sync_live: false })
    const mc = mailchimp({ 'a@example.com': 'subscribed' })
    const r = await greyIcon('A', 'icon', 'u1', mc.deps())
    expect(r).toMatchObject({ ok: true })
    expect((r as any).mailchimp).not.toBe('not_asked')
    expect(mc.s.calls.length).toBeGreaterThan(0)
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
  it('putting back while a journey is live: waiting, the put-back kept for the next try', async () => {
    world([person('A', { mailchimp_status: 'archived_by_bee_hub', mailchimp_choice: 'out', mailchimp_choice_at: iso(NOW), mailchimp_choice_how: 'icon' })])
    const mc = mailchimp({ 'a@example.com': 'archived' }); mc.s.live = ['W']
    const wrap = { ...mc.deps(), addOneImpl: (id: string) => addOneLeadToMailchimp(id, mc.deps()) }
    const r: any = await lightIcon('A', wrap)
    expect(r.mailchimp.outcome).toBe('signup_flows_live')
    expect(lead('A').mailchimp_status).toBe('waiting_restore')
    expect(mc.writes()).toHaveLength(0)
    // the live sync puts them back once the journey is paused: lib/mailchimp-live.test.ts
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
  // mailchimp_choice_how_icon.sql is run (rules read back 2026-12-12), so a grey
  // from the person's own icon now saves too.
  it('a grey from the close screen, the Add or the person\'s own icon passes the real rules', async () => {
    for (const [how, ok] of [['closed_lost', true], ['nurturing_add', true], ['icon', true]] as const) {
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
    })).toEqual(['Bee Hub: Client', 'Bee Hub: Nurturing'])
  })
  it('paid before, no won card, a quote out now: "Past client" and "Active"', async () => {
    expect(await tagsOf('P', () => {
      lead('P').paid_amount = 180
      h.tables.quotes.push({ lead_id: 'P', status: 'awaiting_response', created_at: iso(NOW - 2 * DAY) })
    })).toEqual(['Bee Hub: Past client', 'Bee Hub: Active'])
  })
  it('closed lost straight from the Inbox, never bought: "Never" and "Nurturing"', async () => {
    expect(await tagsOf('L', () => {
      lead('L').jobber_request_id = null
      h.tables.engagements.push({ client_id: 'L', stage: 'Closed Lost', closed_at: iso(NOW - HOUR), closed_reason: 'Price too high' })
    })).toEqual(['Bee Hub: Never', 'Bee Hub: Nurturing'])
  })
  it('a won client with a new job under way: "Client" and "Active" — the two facts move apart', async () => {
    expect(await tagsOf('A', () => {
      h.tables.engagements.push({ client_id: 'A', stage: 'Closed Won', closed_at: iso(NOW - 300 * DAY), closed_reason: 'won' }, { client_id: 'A', stage: 'Job in Progress', closed_at: null })
      h.tables.jobs.push({ lead_id: 'A', status: 'action_required', created_at: iso(NOW - DAY) })
    })).toEqual(['Bee Hub: Client', 'Bee Hub: Active'])
  })
  it('never bought, an assessment booked: "Never" and "Active"', async () => {
    expect(await tagsOf('B', () => {
      h.tables.assessments = [{ lead_id: 'B', status: 'scheduled', scheduled_at: iso(NOW + 3 * DAY), completed_at: null, created_at: iso(NOW - DAY) }]
    })).toEqual(['Bee Hub: Never', 'Bee Hub: Active'])
  })
  it('the old single Clients-status tag is gone', () => {
    const src = readFileSync('lib/mailchimp-sync.ts', 'utf8')
    expect(src).not.toMatch(/clientStatus: status/)
    // and every status tag carries the prefix, so it can never clash with a project type (393 are "Client")
    expect(readFileSync('lib/mailchimp-status-tags.ts', 'utf8').match(/'Bee Hub: [^']+'/g)!.length).toBeGreaterThanOrEqual(10)
  })
})

// The hourly tag refresh's tests went with it (Kevin, 2026-11-29: one live sync).
// Its rules — prefixed status tags, the old plain names cleared once, never an
// owner's tag, the journey lock — are tested on the live sync in
// lib/mailchimp-live.test.ts.

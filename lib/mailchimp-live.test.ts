// lib/mailchimp-live.test.ts — the one live Mailchimp sync (Kevin, 2026-11-29).
// Every run goes through enforceRealRules (the real database's column and
// CHECK rules, lib/db-rules-check.ts), against a fake Mailchimp that keeps
// each contact's status and tags, so "what was sent" can be read back.
import { describe, it, expect, beforeEach, vi } from 'vitest'
vi.mock('./supabase-service', () => ({ supabaseService: {} }))
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { runLiveSync, mergeMember, planMember, partnerTags, LIVE_PROMISE, OLD_STATUS_TAGS, NETWORK_TAG, PARTNER_TAG, VENDOR_TAG, type RecordWant } from './mailchimp-live'
import { enforceRealRules } from './db-rules-check'
import { queuePartnersForMailchimp } from './mailchimp-partners-first'
import { liveClientStatuses } from './mailchimp-sync'

const TEST_LOC = 'a8fe17f6-fd16-4ed3-8730-550a65d69ad6'
const CHATT = 'e7b05e53-7bd7-48de-a13b-10018c8b1b08'
const NOW = new Date('2026-11-29T12:00:00Z').getTime()
const DAY = 86400e3
const MIN = 60e3
const iso = (t: number) => new Date(t).toISOString()
const md5 = (e: string) => createHash('md5').update(e.trim().toLowerCase()).digest('hex')
const B = (t: string) => `Bee Hub: ${t}`

// ── A small in-memory database ───────────────────────────────
let T: Record<string, any[]> = {}
const rpcCalls: string[] = []
function fakeDb() {
  const from = (table: string) => {
    const filters: Array<(r: any) => boolean> = []
    let op: 'select' | 'update' | 'delete' | 'upsert' = 'select', patch: any = null, head = false, lim = Infinity, single = false
    const rows = () => (T[table] ||= []).filter((r) => filters.every((f) => f(r)))
    const q: any = {
      select: (_c?: string, o?: any) => { if (o?.head) head = true; return q },
      eq: (c: string, v: any) => { filters.push((r) => r[c] === v); return q },
      neq: (c: string, v: any) => { filters.push((r) => r[c] !== v); return q },
      in: (c: string, v: any[]) => { filters.push((r) => v.includes(r[c])); return q },
      is: (c: string, v: any) => { filters.push((r) => (r[c] ?? null) === v); return q },
      not: (c: string, k: string, v: any) => { filters.push((r) => (k === 'is' && v === null ? (r[c] ?? null) !== null : true)); return q },
      lte: (c: string, v: any) => { filters.push((r) => String(r[c]) <= String(v)); return q },
      overlaps: (c: string, v: any[]) => { filters.push((r) => (r[c] || []).some((x: string) => v.includes(x))); return q },
      order: () => q, like: () => q,
      limit: (n: number) => { lim = n; return q },
      update: (p: any) => { op = 'update'; patch = p; return q },
      delete: () => { op = 'delete'; return q },
      upsert: (rowOrRows: any, o?: { onConflict?: string; ignoreDuplicates?: boolean }) => {
        const t = (T[table] ||= [])
        const cols = (o?.onConflict || 'list_id,email_key').split(',')
        for (const row of Array.isArray(rowOrRows) ? rowOrRows : [rowOrRows]) {
          const at = t.findIndex((r) => cols.every((c) => r[c] === row[c]))
          if (at >= 0) { if (!o?.ignoreDuplicates) t[at] = { ...t[at], ...row } }
          else t.push(table === 'mailchimp_changes' ? { changed_at: iso(NOW - MIN), next_try_at: iso(NOW - MIN), held_since: null, held_reason: null, tries: 0, ...row } : { ...row })
        }
        return Promise.resolve({ data: null, error: null })
      },
      maybeSingle: () => { single = true; return q },
      single: () => { single = true; return q },
      then: (ok: any, bad: any) => {
        if (op === 'update') { for (const r of rows()) Object.assign(r, patch); return Promise.resolve({ data: null, error: null }).then(ok, bad) }
        if (op === 'delete') { const hit = new Set(rows()); T[table] = T[table].filter((r) => !hit.has(r)); return Promise.resolve({ data: null, error: null }).then(ok, bad) }
        if (head) return Promise.resolve({ count: rows().length, error: null }).then(ok, bad)
        if (single) return Promise.resolve({ data: rows()[0] ?? null, error: null }).then(ok, bad)
        return Promise.resolve({ data: rows().slice(0, lim).map((r) => ({ ...r })), error: null }).then(ok, bad)
      },
    }
    return q
  }
  const rpc = async (name: string, args: any) => {
    rpcCalls.push(name)
    if (name === 'mailchimp_records_for') {
      const keys: string[] = args.p_keys
      const k = (e: any) => String(e || '').trim().toLowerCase()
      return { data: [
        ...(T.leads || []).filter((l) => l.location_uuid === args.p_location && keys.includes(k(l.email))).map((l) => ({ kind: 'lead', record_id: l.id })),
        ...(T.partners || []).filter((p) => p.location_id === args.p_location && keys.includes(k(p.email))).map((p) => ({ kind: 'partner', record_id: p.id })),
      ], error: null }
    }
    if (name === 'marketing_unsubscribe_from_mailchimp') return { data: true, error: null }
    return { data: null, error: null }
  }
  return enforceRealRules({ from, rpc })
}

// ── People ───────────────────────────────────────────────────
// Default: past the Inbox — a closed-lost card, nothing in play (Never / Nurturing).
const lead = (id: string, over: Record<string, any> = {}) => ({
  id, name: `Person ${id}`, email: `${id.toLowerCase()}@example.com`, first_name: 'P', last_name: id, location_uuid: TEST_LOC, location_id: 'loc_test',
  is_junk: false, archived_at: null, marketing_opt_out: false, marketing_unsubscribed_at: null, import_source: 'manual', created_at: iso(NOW - 40 * DAY),
  jobber_request_id: null, jobber_job_id: null, paid_amount: 0, project_type: null, source: null, phone: null,
  mailchimp_choice: null, mailchimp_status: null, mailchimp_sync_error: null, mailchimp_synced_at: null, ...over,
})
const closedCard = (leadId: string, over: Record<string, any> = {}) => ({ id: `e-${leadId}-${Math.random()}`, client_id: leadId, stage: 'Closed Lost', closed_at: iso(NOW - 30 * DAY), closed_reason: 'Went with competitor', ...over })
const partner = (id: string, over: Record<string, any> = {}) => ({ id, location_id: TEST_LOC, email: `${id.toLowerCase()}@partner.com`, name: `Partner ${id}`, first_name: 'Pat', last_name: id, network_types: ['unsure'], deleted_at: null, created_at: iso(NOW - 10 * DAY), unsubscribed_at: null, customer_lead_id: null, is_customer: false, ...over })
const loc = (over: Record<string, any> = {}) => ({ id: TEST_LOC, location_id: 'loc_test', mailchimp_connected: true, mailchimp_access_token: 'tok-abcdefghijklmnop', mailchimp_server_prefix: 'us1', mailchimp_list_id: 'aud1', mailchimp_sync_live: true, mailchimp_first_sync_at: iso(NOW - DAY), ...over })

function world(leads: any[], opts: { cards?: any[]; partners?: any[]; locations?: any[]; tags?: Array<[string, string]>; lookups?: any[]; saidNo?: string[] } = {}) {
  T = {
    leads, partners: opts.partners || [], locations: opts.locations || [loc()],
    engagements: opts.cards ?? leads.map((l) => closedCard(l.id)),
    touchpoints: [], service_requests: [], quotes: [], jobs: [], assessments: [],
    lead_tags: (opts.tags || []).map(([lead_id, tag_lookup_id]) => ({ lead_id, tag_lookup_id })),
    lookups: opts.lookups || [], marketing_unsubscribes: [], mailchimp_refusals: [],
    mailchimp_changes: [], mailchimp_sent: [],
  }
  rpcCalls.length = 0
  saidNo = new Set(opts.saidNo || [])
}
let saidNo = new Set<string>()
const mark = (kind: 'lead' | 'partner', id: string, at = NOW) => {
  T.mailchimp_changes = T.mailchimp_changes.filter((c) => !(c.kind === kind && c.record_id === id))
  T.mailchimp_changes.push({ kind, record_id: id, changed_at: iso(at - MIN), next_try_at: iso(at - MIN), held_since: null, held_reason: null, tries: 0 })
}
const sent = (email: string) => T.mailchimp_sent.find((s) => s.email_key === email)
const leadRow = (id: string) => T.leads.find((l) => l.id === id)

// ── Mailchimp, faked ─────────────────────────────────────────
type Member = { status: string; tags: Set<string>; fname?: string; lname?: string }
function mailchimp(seed: Record<string, { status: string; tags?: string[]; fname?: string; lname?: string }> = {}) {
  const members = new Map<string, Member>()
  for (const [e, m] of Object.entries(seed)) members.set(e, { ...m, tags: new Set(m.tags || []) } as Member)
  const segments = new Map<string, string>() // name -> id
  let segId = 100
  const s = { live: [] as string[], tagFlows: [] as string[], other: false, unreadable: false, flowReads: 0, calls: [] as Array<{ url: string; method: string; body?: any }> }
  for (const m of Array.from(members.values())) for (const t of Array.from(m.tags)) if (!segments.has(t)) segments.set(t, String(segId++))
  const byHash = (url: string) => Array.from(members.keys()).find((e) => url.includes(md5(e)))
  const ok = (b: any = {}, status = 200) => ({ status, text: async () => JSON.stringify(b), json: async () => b, headers: { get: () => null } })
  const fetchImpl = async (url: string, init: any) => {
    const body = init.body ? JSON.parse(init.body) : undefined
    s.calls.push({ url, method: init.method, body })
    if (init.method === 'GET') {
      if (url.includes('/members?status=archived')) { const rows = Array.from(members.entries()).filter(([, m]) => m.status === 'archived').map(([e]) => ({ email_address: e })); return ok({ members: rows, total_items: rows.length }) }
      if (url.includes('/segments?type=static')) { const rows = Array.from(segments.entries()).map(([name, id]) => ({ name, id })); return ok({ segments: rows, total_items: rows.length }) }
      const e = byHash(url); return e ? ok({ status: members.get(e)!.status }) : ok({}, 404)
    }
    if (init.method === 'DELETE') { const e = byHash(url); if (!e) return ok({}, 404); members.get(e)!.status = 'archived'; return ok({}, 204) }
    if (init.method === 'PUT') { const e = byHash(url); if (e) members.get(e)!.status = 'subscribed'; return ok({ status: 'subscribed' }) }
    if (init.method === 'PATCH') {
      const e = byHash(url); if (!e) return ok({ detail: 'not found' }, 404)
      const m = members.get(e)!
      if (body.status) m.status = body.status
      if (body.merge_fields?.FNAME) m.fname = body.merge_fields.FNAME
      if (body.merge_fields?.LNAME) m.lname = body.merge_fields.LNAME
      if (body.email_address && body.email_address !== e) { if (members.has(body.email_address)) return ok({ detail: 'exists' }, 400); members.delete(e); members.set(body.email_address, m) }
      return ok({})
    }
    // POST
    if (/\/segments$/.test(url)) { const id = String(segId++); segments.set(body.name, id); return ok({ id }) }
    const segMatch = url.match(/\/segments\/(\d+)$/)
    if (segMatch) {
      const name = Array.from(segments.entries()).find(([, id]) => id === segMatch[1])![0]
      for (const e of body.members_to_add || []) members.get(e)?.tags.add(name)
      for (const e of body.members_to_remove || []) members.get(e)?.tags.delete(name)
      return ok({})
    }
    // the 500-at-a-time add
    const new_members: any[] = []; const errors: any[] = []
    for (const m of body.members) {
      const e = String(m.email_address).toLowerCase()
      if (members.has(e)) errors.push({ email_address: e, error_code: 'ERROR_CONTACT_EXISTS', error: 'already a list member' })
      else { members.set(e, { status: 'subscribed', tags: new Set(), fname: m.merge_fields?.FNAME, lname: m.merge_fields?.LNAME }); new_members.push({ email_address: e }) }
    }
    return ok({ new_members, errors, total_updated: 0 })
  }
  const readFlowsImpl = async () => {
    s.flowReads++
    if (s.unreadable) return { ok: false, reason: 'request_failed', detail: 'x' } as any
    const flows = [
      ...s.live.map((name) => ({ name, live: true, start: 'signup' })),
      ...s.tagFlows.map((tag) => ({ name: `On ${tag}`, live: true, start: 'tag', tag })),
      ...(s.other ? [{ name: 'Birthday', live: true, start: 'other' }] : []),
    ]
    return { ok: true, flows, mustPause: s.live.map((name) => ({ name, live: true, start: 'signup' })), tagFlows: s.tagFlows.map((tag) => ({ name: `On ${tag}`, tag })), kevinConditional: [], fingerprint: `f:${s.live.join(',')}:${s.tagFlows.join(',')}:${s.other}` } as any
  }
  const writes = () => s.calls.filter((c) => c.method !== 'GET')
  const tagsOf = (e: string) => Array.from(members.get(e)?.tags || []).sort()
  return { s, members, writes, tagsOf, deps: (now = NOW, extra: Record<string, any> = {}) => ({ db: fakeDb(), fetchImpl: fetchImpl as any, readFlowsImpl, sleep: async () => {}, now: () => now, saidNoImpl: async () => saidNo, partnerBlockImpl: async (_db: any, id: string) => blocks[id] ?? null,
    // The full read of old unsubscribes is done here; its own tests are in lib/mailchimp-said-no-history.test.ts.
    historyStateImpl: async () => 'done' as const, ...extra }) }
}
let blocks: Record<string, string> = {}
beforeEach(() => { blocks = {} })

// ═════════════════════════════════════════════════════════════
describe('the pure rules', () => {
  it('partners: "Bee Hub: Network" for everyone, plus Partner / Vendor where known; unsure gets Network only', () => {
    expect(partnerTags(['partner'])).toEqual([NETWORK_TAG, PARTNER_TAG])
    expect(partnerTags(['vendor'])).toEqual([NETWORK_TAG, VENDOR_TAG])
    expect(partnerTags(['partner', 'vendor'])).toEqual([NETWORK_TAG, PARTNER_TAG, VENDOR_TAG])
    expect(partnerTags(['unsure'])).toEqual([NETWORK_TAG])
    expect(partnerTags(null)).toEqual([NETWORK_TAG])
  })
  it('one address, two records: the strongest status wins, every record\'s tags are pooled', () => {
    const a: RecordWant = { key: 'lead:a', state: 'in', kind: 'lead', fname: 'A', lname: 'One', createdAt: '2025', buyer: B('Never'), stage: B('Active'), own: ['Moving'], restore: false }
    const b: RecordWant = { key: 'lead:b', state: 'in', kind: 'lead', fname: 'B', lname: 'Two', createdAt: '2024', buyer: B('Client'), stage: B('Nurturing'), own: ['VIP'], restore: false }
    const p: RecordWant = { key: 'partner:p', state: 'in', kind: 'partner', fname: 'P', lname: 'P', createdAt: '2023', tags: [NETWORK_TAG, VENDOR_TAG] }
    const w: any = mergeMember([a, b, p])
    expect(w.tags).toEqual([B('Client'), B('Active'), 'VIP', 'Moving', NETWORK_TAG, VENDOR_TAG])
    expect([w.fname, w.lname]).toEqual(['B', 'Two'])
  })
  it('a greyed icon on any record leaves the contact alone; a no wins over a yes; back in the Inbox is never archived', () => {
    const yes: RecordWant = { key: 'lead:a', state: 'in', kind: 'lead', fname: '', lname: '', createdAt: '', buyer: B('Never'), stage: null, own: [], restore: false }
    expect(mergeMember([yes, { key: 'partner:p', state: 'skip' }])).toEqual({ action: 'skip' })
    expect(mergeMember([yes, { key: 'partner:p', state: 'no' }])).toEqual({ action: 'no' })
    expect(mergeMember([{ key: 'lead:a', state: 'leave' }])).toEqual({ action: 'skip' })
    expect(mergeMember([{ key: 'lead:a', state: 'out' }])).toEqual({ action: 'gone' })
  })
  it('only what differs from what was last sent; tags one by one, never the whole set', () => {
    const want: any = { action: 'in', fname: 'Ann', lname: 'Lee', tags: [B('Client'), B('Nurturing'), 'Moving'], own: ['Moving'], lead: true, partner: false, restore: false }
    const last: any = { location_id: TEST_LOC, list_id: 'aud1', email_key: 'a@x.com', records: [], fname: 'Ann', lname: 'Lee', status: 'subscribed', tags: [B('Client'), B('Active'), 'Moving'] }
    expect(planMember(want, last)).toEqual({ kind: 'in', add: null, names: null, tagAdds: [B('Nurturing')], tagRemoves: [B('Active')], oldRemoves: [] })
    expect(planMember(want, { ...last, tags: want.tags })).toEqual({ kind: 'none' })
    expect(planMember({ ...want, lname: 'Lee-Smith' }, { ...last, tags: want.tags })).toEqual({ kind: 'in', add: null, names: { LNAME: 'Lee-Smith' }, tagAdds: [], tagRemoves: [], oldRemoves: [] })
  })
  it('never re-subscribes: someone unsubscribed stays unsubscribed', () => {
    const want: any = { action: 'in', fname: 'A', lname: 'B', tags: [], own: [], lead: true, partner: false, restore: false }
    expect(planMember(want, { location_id: '', list_id: '', email_key: '', records: [], fname: null, lname: null, status: 'unsubscribed', tags: [] })).toEqual({ kind: 'none' })
  })
})

describe('a changed person reaches Mailchimp, and only what changed', () => {
  it('new, past the Inbox: added with the 500-at-a-time add (update_existing false), then tags one by one; "Last synced" moves', async () => {
    world([lead('A', { project_type: 'Moving', source: 'Webform' })]); mark('lead', 'A')
    const mc = mailchimp()
    const r = await runLiveSync(mc.deps())
    expect(r).toMatchObject({ due: 1, added: 1, held: 0 })
    const add = mc.writes().find((c) => /\/lists\/aud1$/.test(c.url))!
    expect(add.body.update_existing).toBe(false)
    expect(add.body.members[0]).toMatchObject({ email_address: 'a@example.com', status: 'subscribed', merge_fields: { FNAME: 'P', LNAME: 'A' } })
    expect(add.body.members[0].tags).toBeUndefined() // the add cannot carry tags (Mailchimp's schema)
    expect(mc.tagsOf('a@example.com')).toEqual([B('Never'), B('Nurturing'), 'Moving', 'Webform'].sort())
    expect(sent('a@example.com')).toMatchObject({ status: 'subscribed', records: ['lead:A'], sent_at: iso(NOW) })
    expect(leadRow('A')).toMatchObject({ mailchimp_status: 'subscribed', mailchimp_synced_at: iso(NOW), mailchimp_sync_error: null })
    expect(T.mailchimp_changes).toEqual([])
  })
  it('changed again with nothing Mailchimp shows: no journey read, no write, "Last synced" stays put', async () => {
    world([lead('A')]); mark('lead', 'A')
    const mc = mailchimp()
    await runLiveSync(mc.deps())
    const before = { ...sent('a@example.com') }
    mark('lead', 'A', NOW + 15 * MIN); mc.s.calls.length = 0; mc.s.flowReads = 0
    await runLiveSync(mc.deps(NOW + 15 * MIN))
    expect(mc.writes()).toEqual([])
    expect(mc.s.flowReads).toBe(0)
    expect(sent('a@example.com')!.sent_at).toBe(before.sent_at)
    expect(T.mailchimp_changes).toEqual([])
  })
  it('the owner adds a tag: that one tag goes on; takes it off: that one comes off — nothing else is touched', async () => {
    world([lead('A')], { lookups: [{ id: 'tg1', label: 'VIP', category: 'tags', location_id: TEST_LOC }] }); mark('lead', 'A')
    const mc = mailchimp()
    await runLiveSync(mc.deps())
    mc.members.get('a@example.com')!.tags.add('Owner typed this in Mailchimp')
    T.lead_tags.push({ lead_id: 'A', tag_lookup_id: 'tg1' }); mark('lead', 'A', NOW + 15 * MIN); mc.s.calls.length = 0
    await runLiveSync(mc.deps(NOW + 15 * MIN))
    expect(mc.writes().map((c) => c.body)).toEqual([{ name: 'VIP', static_segment: [] }, { members_to_add: ['a@example.com'] }])
    T.lead_tags = []; mark('lead', 'A', NOW + 30 * MIN); mc.s.calls.length = 0
    await runLiveSync(mc.deps(NOW + 30 * MIN))
    expect(mc.writes().map((c) => c.body)).toEqual([{ members_to_remove: ['a@example.com'] }])
    expect(mc.tagsOf('a@example.com')).toContain('Owner typed this in Mailchimp')
  })
  it('the status moves (a new job under way): Active goes on, Nurturing comes off', async () => {
    world([lead('A')]); mark('lead', 'A')
    const mc = mailchimp()
    await runLiveSync(mc.deps())
    T.jobs.push({ id: 'j1', lead_id: 'A', status: 'active', created_at: iso(NOW) }); mark('lead', 'A', NOW + 15 * MIN)
    await runLiveSync(mc.deps(NOW + 15 * MIN))
    expect(mc.tagsOf('a@example.com')).toEqual([B('Active'), B('Never')].sort())
  })
  it('people already in Mailchimp: a name change goes through (PATCH, merge fields only)', async () => {
    world([lead('A')]); mark('lead', 'A')
    const mc = mailchimp()
    await runLiveSync(mc.deps())
    leadRow('A').last_name = 'Smith'; mark('lead', 'A', NOW + 15 * MIN); mc.s.calls.length = 0
    await runLiveSync(mc.deps(NOW + 15 * MIN))
    expect(mc.writes()).toEqual([expect.objectContaining({ method: 'PATCH', body: { merge_fields: { LNAME: 'Smith' } } })])
  })
  it('an email change moves the same Mailchimp contact to the new address (never a second contact)', async () => {
    world([lead('A')]); mark('lead', 'A')
    const mc = mailchimp()
    await runLiveSync(mc.deps())
    leadRow('A').email = 'new@example.com'; mark('lead', 'A', NOW + 15 * MIN); mc.s.calls.length = 0
    await runLiveSync(mc.deps(NOW + 15 * MIN))
    expect(mc.writes()).toEqual([expect.objectContaining({ method: 'PATCH', url: expect.stringContaining(md5('a@example.com')), body: { email_address: 'new@example.com' } })])
    expect(mc.members.has('a@example.com')).toBe(false)
    expect(mc.members.get('new@example.com')!.status).toBe('subscribed')
    expect(sent('new@example.com')).toMatchObject({ status: 'subscribed', records: ['lead:A'] })
    expect(sent('a@example.com')).toMatchObject({ status: 'archived', records: [] })
  })
  it('said no to marketing in Bee Hub: unsubscribed in Mailchimp (PATCH), never subscribed again', async () => {
    world([lead('A')]); mark('lead', 'A')
    const mc = mailchimp()
    await runLiveSync(mc.deps())
    leadRow('A').marketing_opt_out = true; mark('lead', 'A', NOW + 15 * MIN); mc.s.calls.length = 0
    await runLiveSync(mc.deps(NOW + 15 * MIN))
    expect(mc.writes()).toEqual([expect.objectContaining({ method: 'PATCH', body: { status: 'unsubscribed' } })])
    expect(mc.members.get('a@example.com')!.status).toBe('unsubscribed')
    // the no-marketing list too, and a later change never brings them back
    leadRow('A').last_name = 'Later'; mark('lead', 'A', NOW + 30 * MIN); mc.s.calls.length = 0
    await runLiveSync(mc.deps(NOW + 30 * MIN))
    expect(mc.writes()).toEqual([])
    expect(mc.members.get('a@example.com')!.status).toBe('unsubscribed')
  })
  it('already in Mailchimp before Bee Hub (imported): never re-added; names and tags go through; the other status tags and the old plain names come off, never an owner\'s', async () => {
    world([lead('A', { project_type: 'Client' })], { lookups: [{ id: 'x', label: 'Past', category: 'tags', location_id: null }] }); mark('lead', 'A')
    const mc = mailchimp({ 'a@example.com': { status: 'subscribed', tags: [B('Active'), 'New', 'Client', 'Past', 'Owner tag'] } })
    const r = await runLiveSync(mc.deps())
    expect(r.added).toBe(0)
    expect(mc.tagsOf('a@example.com')).toEqual([B('Never'), B('Nurturing'), 'Client', 'Past', 'Owner tag'].sort())
    expect(mc.members.get('a@example.com')).toMatchObject({ fname: 'P', lname: 'A', status: 'subscribed' })
    expect(leadRow('A').mailchimp_status).toBe('already_in_mailchimp')
    expect(OLD_STATUS_TAGS).toContain('New')
  })
  it('an unsubscribed contact found on the add is never subscribed again', async () => {
    world([lead('A')]); mark('lead', 'A')
    const mc = mailchimp({ 'a@example.com': { status: 'unsubscribed' } })
    await runLiveSync(mc.deps())
    expect(mc.members.get('a@example.com')!.status).toBe('unsubscribed')
    // The add itself says "subscribed" for a NEW address and is refused for
    // anyone already there (update_existing false). Nothing that changes an
    // existing contact ever says it.
    expect(mc.writes().filter((c) => c.method === 'PATCH' || c.method === 'PUT').map((c) => c.body?.status)).not.toContain('subscribed')
    expect(mc.writes().filter((c) => /\/lists\/aud1$/.test(c.url)).every((c) => c.body.update_existing === false)).toBe(true)
  })
})

describe('who leaves Mailchimp, and who never does', () => {
  it('the Recycle Bin: archived in Mailchimp (never a permanent delete); out of the bin: put back', async () => {
    world([lead('A')]); mark('lead', 'A')
    const mc = mailchimp()
    await runLiveSync(mc.deps())
    leadRow('A').is_junk = true; mark('lead', 'A', NOW + 15 * MIN)
    await runLiveSync(mc.deps(NOW + 15 * MIN))
    expect(mc.members.get('a@example.com')!.status).toBe('archived')
    expect(leadRow('A').mailchimp_status).toBe('archived_by_bee_hub')
    leadRow('A').is_junk = false; mark('lead', 'A', NOW + 30 * MIN); mc.s.calls.length = 0
    await runLiveSync(mc.deps(NOW + 30 * MIN))
    expect(mc.writes().map((c) => c.method)).toContain('PUT')
    expect(mc.members.get('a@example.com')!.status).toBe('subscribed')
  })
  it('back in the Inbox after a website resubmission: left exactly as they are', async () => {
    world([lead('A')]); mark('lead', 'A')
    const mc = mailchimp()
    await runLiveSync(mc.deps())
    T.engagements.push({ id: 'open', client_id: 'A', stage: 'New Lead', closed_at: null, closed_reason: null })
    T.touchpoints.push({ lead_id: 'A', kind: 'system', label: 'Webform resubmission', occurred_at: iso(NOW) })
    T.engagements = T.engagements.filter((e) => e.id === 'open').map((e) => ({ ...e }))
    // really back in the Inbox, by the same live status the Inbox reads
    expect((await liveClientStatuses(fakeDb(), ['A'], NOW + 15 * MIN)).A).toBe('New')
    mark('lead', 'A', NOW + 15 * MIN); mc.s.calls.length = 0
    await runLiveSync(mc.deps(NOW + 15 * MIN))
    expect(mc.writes()).toEqual([])
    expect(mc.writes().filter((c) => c.method === 'DELETE')).toEqual([])
    expect(mc.members.get('a@example.com')!.status).toBe('subscribed')
  })
  it('binned before Bee Hub ever sent them: Mailchimp is not touched (only what Bee Hub sent is ever archived)', async () => {
    world([lead('A', { is_junk: true })]); mark('lead', 'A')
    const mc = mailchimp({ 'a@example.com': { status: 'subscribed' } })
    await runLiveSync(mc.deps())
    expect(mc.writes()).toEqual([])
    expect(mc.members.get('a@example.com')!.status).toBe('subscribed')
  })
  it('moved to a location without Mailchimp: archived in the old audience', async () => {
    world([lead('A')], { locations: [loc(), loc({ id: CHATT, location_id: 'loc_chatt', mailchimp_sync_live: false })] }); mark('lead', 'A')
    const mc = mailchimp()
    await runLiveSync(mc.deps())
    leadRow('A').location_uuid = CHATT; mark('lead', 'A', NOW + 15 * MIN)
    await runLiveSync(mc.deps(NOW + 15 * MIN))
    expect(mc.members.get('a@example.com')!.status).toBe('archived')
    expect(sent('a@example.com')!.status).toBe('archived')
  })
  it('a greyed Mailchimp icon: the live sync leaves them alone (the icon archives and puts back itself)', async () => {
    world([lead('A', { mailchimp_choice: 'out' })]); mark('lead', 'A')
    const mc = mailchimp()
    await runLiveSync(mc.deps())
    // (Every run first reads the audience's notifications and Mailchimp's
    // unsubscribed / cleaned lists — GETs only; nothing is written.)
    expect(mc.s.calls.filter((c) => !(c.method === 'GET' && (/\/webhooks$/.test(c.url) || /\/members\?status=(unsubscribed|cleaned)&since_last_changed=/.test(c.url))))).toEqual([])
    expect(T.mailchimp_changes).toEqual([])
  })
  it('a Junk Lead or duplicate card, still in the Inbox, said no, or no email: never added', async () => {
    world([
      lead('J', {}), lead('I'), lead('N', { marketing_opt_out: true }), lead('E', { email: null }), lead('L'),
    ], { cards: [closedCard('J', { closed_reason: 'Junk Lead' }), { id: 'o', client_id: 'I', stage: 'New Lead', closed_at: null, closed_reason: null }, closedCard('N'), closedCard('E'), closedCard('L')], saidNo: ['l@example.com'] })
    for (const id of ['J', 'I', 'N', 'E', 'L']) mark('lead', id)
    const mc = mailchimp()
    const r = await runLiveSync(mc.deps())
    expect(r.added).toBe(0)
    expect(mc.writes().filter((c) => /\/lists\/aud1$/.test(c.url))).toEqual([])
  })
  it('a location not open before roll-out (Chattanooga): nothing read from Mailchimp, nothing sent; the change waits', async () => {
    world([lead('A', { location_uuid: CHATT })], { locations: [loc({ id: CHATT })] }); mark('lead', 'A')
    const mc = mailchimp()
    const r = await runLiveSync(mc.deps())
    expect(r.notReady).toBe(1)
    expect(mc.s.calls).toEqual([])
    expect(T.mailchimp_changes).toHaveLength(1)
  })
})

describe('the journey check: fresh before each send, no caching', () => {
  it('read once per location per run, right before its sends — and again right before its tags', async () => {
    world([lead('A'), lead('B')]); mark('lead', 'A'); mark('lead', 'B')
    const mc = mailchimp()
    await runLiveSync(mc.deps())
    expect(mc.s.flowReads).toBe(2)
    mark('lead', 'A', NOW + 15 * MIN); leadRow('A').last_name = 'X'
    await runLiveSync(mc.deps(NOW + 15 * MIN))
    expect(mc.s.flowReads).toBe(3) // read again on the next run: never remembered
  })
  it('a live sign-up journey: nobody is added, they wait (the waiting list), the change is kept; paused → added next run', async () => {
    world([lead('A')]); mark('lead', 'A')
    const mc = mailchimp(); mc.s.live = ['Welcome']
    const r = await runLiveSync(mc.deps())
    expect(r).toMatchObject({ added: 0, held: 1 })
    expect(mc.writes()).toEqual([])
    expect(leadRow('A').mailchimp_status).toBe('waiting')
    expect(leadRow('A').mailchimp_sync_error).toMatch(/^waiting: signup_flows_live since /)
    expect(T.mailchimp_changes[0]).toMatchObject({ held_reason: 'signup_flows_live', tries: 1, held_since: iso(NOW) })
    mc.s.live = []
    const r2 = await runLiveSync(mc.deps(NOW + 15 * MIN))
    expect(r2.added).toBe(1)
    expect(T.mailchimp_changes).toEqual([])
  })
  it('a live sign-up journey still lets a name change through for someone already there', async () => {
    world([lead('A')]); mark('lead', 'A')
    const mc = mailchimp()
    await runLiveSync(mc.deps())
    mc.s.live = ['Welcome']; leadRow('A').first_name = 'Ann'; mark('lead', 'A', NOW + 15 * MIN); mc.s.calls.length = 0
    await runLiveSync(mc.deps(NOW + 15 * MIN))
    expect(mc.writes()).toEqual([expect.objectContaining({ method: 'PATCH', body: { merge_fields: { FNAME: 'Ann' } } })])
  })
  it('Mailchimp unreadable: nothing is sent at this location', async () => {
    world([lead('A')]); mark('lead', 'A')
    const mc = mailchimp(); mc.s.unreadable = true
    const r = await runLiveSync(mc.deps())
    expect(mc.writes()).toEqual([])
    expect(r.held).toBe(1)
  })
  it('a journey that starts on a tag: that tag is held back (named), every other tag goes', async () => {
    world([lead('A', { project_type: 'Moving' })]); mark('lead', 'A')
    const mc = mailchimp(); mc.s.tagFlows = ['Moving']
    const r = await runLiveSync(mc.deps())
    expect(r.tagsHeld).toEqual(['Moving'])
    expect(mc.tagsOf('a@example.com')).toEqual([B('Never'), B('Nurturing')].sort())
    expect(sent('a@example.com')!.tags).not.toContain('Moving') // so the next run tries it again
  })
  it('a live journey that starts on something Bee Hub cannot name: no tag added or removed at all', async () => {
    world([lead('A')]); mark('lead', 'A')
    const mc = mailchimp()
    await runLiveSync(mc.deps())
    mc.s.other = true
    T.jobs.push({ id: 'j1', lead_id: 'A', status: 'active', created_at: iso(NOW) }); mark('lead', 'A', NOW + 15 * MIN); mc.s.calls.length = 0
    const r = await runLiveSync(mc.deps(NOW + 15 * MIN))
    expect(mc.writes()).toEqual([])
    expect(r.held).toBe(1)
    expect(sent('a@example.com')!.tags).toContain(B('Nurturing')) // still what Mailchimp has
  })
  it('held for 30 days: given up, the reason kept, off the list', async () => {
    world([lead('A')]); mark('lead', 'A')
    const mc = mailchimp(); mc.s.live = ['Welcome']
    await runLiveSync(mc.deps())
    T.mailchimp_changes[0].next_try_at = iso(NOW)
    const r = await runLiveSync(mc.deps(NOW + 31 * DAY))
    expect(r.gaveUp).toBe(1)
    expect(T.mailchimp_changes).toEqual([])
  })
})

describe('partners: the same list and the same worker', () => {
  it('"Bee Hub: Network" for all, plus Partner / Vendor where known', async () => {
    world([], { partners: [partner('P', { network_types: ['partner'] }), partner('V', { network_types: ['vendor', 'partner'] }), partner('U')] })
    for (const id of ['P', 'V', 'U']) mark('partner', id)
    const mc = mailchimp()
    const r = await runLiveSync(mc.deps())
    expect(r.added).toBe(3)
    expect(mc.tagsOf('p@partner.com')).toEqual([NETWORK_TAG, PARTNER_TAG].sort())
    expect(mc.tagsOf('v@partner.com')).toEqual([NETWORK_TAG, PARTNER_TAG, VENDOR_TAG].sort())
    expect(mc.tagsOf('u@partner.com')).toEqual([NETWORK_TAG])
  })
  it('partner_send_block_reason first: unsubscribed → unsubscribed in Mailchimp; a failed check → held, nothing sent', async () => {
    world([], { partners: [partner('P'), partner('Q')] })
    mark('partner', 'P'); mark('partner', 'Q')
    blocks = { P: 'unsubscribed', Q: 'check_failed' }
    const mc = mailchimp({ 'p@partner.com': { status: 'subscribed' } })
    const r = await runLiveSync(mc.deps())
    expect(mc.members.get('p@partner.com')!.status).toBe('unsubscribed')
    expect(mc.members.has('q@partner.com')).toBe(false)
    expect(r.held).toBe(1)
  })
  it('a type changed from unsure to vendor: Vendor goes on, Network stays', async () => {
    world([], { partners: [partner('P')] }); mark('partner', 'P')
    const mc = mailchimp()
    await runLiveSync(mc.deps())
    T.partners[0].network_types = ['vendor']; mark('partner', 'P', NOW + 15 * MIN); mc.s.calls.length = 0
    await runLiveSync(mc.deps(NOW + 15 * MIN))
    expect(mc.writes().map((c) => c.body)).toEqual([{ name: VENDOR_TAG, static_segment: [] }, { members_to_add: ['p@partner.com'] }])
  })
  it('a client who is also on the Network list is ONE contact: a client status change never removes "Bee Hub: Network"', async () => {
    world([lead('A', { email: 'both@x.com' })], { partners: [partner('P', { email: 'both@x.com', network_types: ['partner'] })] })
    mark('lead', 'A'); mark('partner', 'P')
    const mc = mailchimp()
    const r = await runLiveSync(mc.deps())
    expect(r.added).toBe(1)
    expect(mc.tagsOf('both@x.com')).toEqual([B('Never'), B('Nurturing'), NETWORK_TAG, PARTNER_TAG].sort())
    T.jobs.push({ id: 'j1', lead_id: 'A', status: 'active', created_at: iso(NOW) }); mark('lead', 'A', NOW + 15 * MIN)
    await runLiveSync(mc.deps(NOW + 15 * MIN))
    expect(mc.tagsOf('both@x.com')).toEqual([B('Active'), B('Never'), NETWORK_TAG, PARTNER_TAG].sort())
    expect(sent('both@x.com')!.records.sort()).toEqual(['lead:A', 'partner:P'])
  })
  it('deleted from the Network list: archived (it was Bee Hub that added them)', async () => {
    world([], { partners: [partner('P')] }); mark('partner', 'P')
    const mc = mailchimp()
    await runLiveSync(mc.deps())
    T.partners[0].deleted_at = iso(NOW); mark('partner', 'P', NOW + 15 * MIN)
    await runLiveSync(mc.deps(NOW + 15 * MIN))
    expect(mc.members.get('p@partner.com')!.status).toBe('archived')
  })
})

// The partner gap (Kevin, 2026-12-11): a location's first sync sent leads only;
// its partners reached Mailchimp only when their record changed. Now the press
// puts the never-sent partners on this list (lib/mailchimp-partners-first.ts).
describe('the partner gap: a first sync sends partners as well as leads', () => {
  const queue = (extra: Record<string, any> = {}) => queuePartnersForMailchimp(fakeDb(), TEST_LOC, { historyStateImpl: async () => 'done', partnerBlockImpl: async (_db: any, id: string) => blocks[id] ?? null, ...extra })

  it('A first sync sends partners as well as leads: every never-sent partner with an email is queued, then sent with its Network tags', async () => {
    world([], { partners: [partner('P', { network_types: ['partner'] }), partner('V', { network_types: ['vendor'] }), partner('U'), partner('N', { email: null }), partner('D', { deleted_at: iso(NOW) })] })
    const q = await queue()
    expect(q).toEqual({ queued: 3, alreadySent: 0, blocked: 0 })
    expect(T.mailchimp_changes.map((c) => `${c.kind}:${c.record_id}`).sort()).toEqual(['partner:P', 'partner:U', 'partner:V'])
    const mc = mailchimp()
    const r = await runLiveSync(mc.deps())
    expect(r.added).toBe(3)
    expect(mc.tagsOf('p@partner.com')).toEqual([NETWORK_TAG, PARTNER_TAG].sort())
    expect(mc.tagsOf('v@partner.com')).toEqual([NETWORK_TAG, VENDOR_TAG].sort())
    expect(mc.tagsOf('u@partner.com')).toEqual([NETWORK_TAG])
    expect(T.mailchimp_changes).toEqual([])
    // Pressed again: everyone already went, nobody is queued twice.
    expect(await queue()).toEqual({ queued: 0, alreadySent: 3, blocked: 0 })
    expect(T.mailchimp_changes).toEqual([])
  })

  it('A partner is checked with partner_send_block_reason before being sent: at the queue, and again at the send', async () => {
    world([], { partners: [partner('P'), partner('Q'), partner('R')] })
    blocks = { P: 'unsubscribed', Q: 'check_failed' }
    const q = await queue()
    // Blocked: not queued. A check that failed: queued, and the send checks again.
    expect(q).toEqual({ queued: 2, alreadySent: 0, blocked: 1 })
    expect(T.mailchimp_changes.map((c) => c.record_id).sort()).toEqual(['Q', 'R'])
    rpcCalls.length = 0
    // Blocked between the press and the send: still never sent.
    blocks = { P: 'unsubscribed', Q: 'check_failed', R: 'no_emails' }
    const mc = mailchimp()
    const r = await runLiveSync(mc.deps())
    expect(mc.members.size).toBe(0)
    expect(mc.writes()).toEqual([])
    expect(r.held).toBe(1) // Q, until the check can be made
  })

  it('the real check is the database function, never either partner unsubscribe store read directly', async () => {
    world([], { partners: [partner('P')] })
    const calls: string[] = []
    const db = fakeDb()
    const spy = { ...db, rpc: async (n: string, a: any) => { calls.push(n); return db.rpc(n, a) }, from: (t: string) => { calls.push(`from:${t}`); return db.from(t) } }
    await queuePartnersForMailchimp(spy, TEST_LOC, { historyStateImpl: async () => 'done' })
    expect(calls).toContain('partner_send_block_reason')
    expect(calls.filter((c) => /unsub/i.test(c) && c.startsWith('from:'))).toEqual([])
    const src = readFileSync('lib/mailchimp-partners-first.ts', 'utf8')
    expect(src).not.toMatch(/from\(['"](partner_unsubscribes|marketing_unsubscribes)['"]\)/)
    expect(src).not.toMatch(/unsubscribed_at/)
  })

  it('A partner is never sent before the old-unsubscribe read has finished: not queued, and held at the send', async () => {
    world([], { partners: [partner('P')] })
    for (const state of ['not_done', 'unreadable'] as const) {
      const q = await queue({ historyStateImpl: async () => state })
      expect(q).toEqual({ queued: 0, alreadySent: 0, blocked: 0, held: 'said_no_read_pending' })
      expect(T.mailchimp_changes).toEqual([])
    }
    // Marked some other way (their record changed) while the read is unfinished: held, nothing sent.
    mark('partner', 'P')
    const mc = mailchimp()
    const r = await runLiveSync(mc.deps(NOW, { historyStateImpl: async () => 'not_done' }))
    expect(mc.writes()).toEqual([])
    expect(r.held).toBe(1)
    expect(T.mailchimp_changes[0].held_reason).toBe('said_no_read_pending')
    // Read finished: the next run sends them.
    const r2 = await runLiveSync(mc.deps(NOW + 15 * MIN))
    expect(r2.added).toBe(1)
  })

  it('the journey lock applies, fresh: a live sign-up journey holds the queued partners; a tag journey holds that tag', async () => {
    world([], { partners: [partner('P', { network_types: ['partner'] })] })
    await queue()
    const mc = mailchimp(); mc.s.live = ['Welcome']
    const r = await runLiveSync(mc.deps())
    expect(mc.members.size).toBe(0); expect(r.held).toBe(1)
    mc.s.live = []; mc.s.tagFlows = [PARTNER_TAG]
    const r2 = await runLiveSync(mc.deps(NOW + 15 * MIN))
    expect(r2.added).toBe(1)
    expect(mc.tagsOf('p@partner.com')).toEqual([NETWORK_TAG])
    expect(r2.tagsHeld).toEqual([PARTNER_TAG])
  })

  it('A partner and a lead on one email stay one Mailchimp contact, and neither one\'s tags remove the other\'s', async () => {
    // The lead went over in the first sync (no live-sync record of it yet), with its tags.
    world([lead('A', { email: 'both@x.com' })], { partners: [partner('P', { email: 'both@x.com', network_types: ['vendor'] })], tags: [['A', 'tag-moving']], lookups: [{ id: 'tag-moving', label: 'Moving', category: 'tag', location_id: null }] })
    const mc = mailchimp({ 'both@x.com': { status: 'subscribed', tags: [B('Never'), B('Nurturing'), 'Moving', 'Owner kept this'] } })
    await queue()
    const r = await runLiveSync(mc.deps())
    expect(r.added).toBe(0)
    expect(mc.members.size).toBe(1)
    expect(mc.tagsOf('both@x.com')).toEqual([B('Never'), B('Nurturing'), NETWORK_TAG, VENDOR_TAG, 'Moving', 'Owner kept this'].sort())
    expect(mc.writes().filter((c) => c.body?.members_to_remove).flatMap((c) => c.body.members_to_remove)).toEqual([])
    expect(sent('both@x.com')!.records.sort()).toEqual(['lead:A', 'partner:P'])
    // Then the lead's status moves: Network and Vendor stay.
    T.jobs.push({ id: 'j1', lead_id: 'A', status: 'active', created_at: iso(NOW) }); mark('lead', 'A', NOW + 15 * MIN)
    await runLiveSync(mc.deps(NOW + 15 * MIN))
    expect(mc.tagsOf('both@x.com')).toEqual([B('Active'), B('Never'), NETWORK_TAG, VENDOR_TAG, 'Moving', 'Owner kept this'].sort())
    // And the partner's type moves: the lead's tags stay.
    T.partners[0].network_types = ['partner']; mark('partner', 'P', NOW + 30 * MIN)
    await runLiveSync(mc.deps(NOW + 30 * MIN))
    expect(mc.tagsOf('both@x.com')).toEqual([B('Active'), B('Never'), NETWORK_TAG, PARTNER_TAG, 'Moving', 'Owner kept this'].sort())
  })

  it('someone already waiting keeps their place and their hold (never reset by a press)', async () => {
    world([], { partners: [partner('P')] })
    T.mailchimp_changes.push({ kind: 'partner', record_id: 'P', changed_at: iso(NOW - DAY), next_try_at: iso(NOW + MIN), held_since: iso(NOW - DAY), held_reason: 'signup_flows_live', tries: 4 })
    await queue()
    expect(T.mailchimp_changes).toHaveLength(1)
    expect(T.mailchimp_changes[0]).toMatchObject({ held_since: iso(NOW - DAY), tries: 4 })
  })
})

describe('bulk changes batch', () => {
  it('600 people changed at once: two adds (500 + 100), and each tag in two calls — not 600 of each', async () => {
    const many = Array.from({ length: 600 }, (_, i) => lead(`L${i}`))
    world(many); for (const l of many) mark('lead', l.id)
    const mc = mailchimp()
    const r = await runLiveSync(mc.deps())
    expect(r.added).toBe(600)
    const adds = mc.writes().filter((c) => /\/lists\/aud1$/.test(c.url))
    expect(adds.map((c) => c.body.members.length)).toEqual([500, 100])
    const tagCalls = mc.writes().filter((c) => /\/segments\/\d+$/.test(c.url))
    expect(tagCalls).toHaveLength(4) // Never ×2, Nurturing ×2
  })
})

describe('where it runs, and what the screen says', () => {
  it('every 15 minutes, its own cron; the hourly adds and the tag refresh are gone', () => {
    const vercel = JSON.parse(readFileSync('vercel.json', 'utf8'))
    expect(vercel.crons.find((c: any) => c.path === '/api/cron/mailchimp-live').schedule).toBe('5,20,35,50 * * * *')
    expect(vercel.crons.some((c: any) => c.path === '/api/cron/mailchimp-adds')).toBe(false)
    const { existsSync } = require('node:fs')
    expect(existsSync('lib/mailchimp-tag-refresh.ts')).toBe(false)
    expect(existsSync('app/api/cron/mailchimp-adds/route.ts')).toBe(false)
  })
  it('the cron route needs CRON_SECRET, like every cron', () => {
    const src = readFileSync('app/api/cron/mailchimp-live/route.ts', 'utf8')
    expect(src).toMatch(/process\.env\.CRON_SECRET/)
    expect(src).toMatch(/Bearer \$\{secret\}/)
  })
  it('the Mailchimp screen says "Changes reach Mailchimp within 15 minutes."', () => {
    expect(LIVE_PROMISE).toBe('Changes reach Mailchimp within 15 minutes.')
    expect(readFileSync('components/settings/MailchimpConnectionScreen.jsx', 'utf8')).toContain('>Changes reach Mailchimp within 15 minutes.<')
  })
  it('"Last synced" reads the last real send: the live sync\'s sent_at, never a check that changed nothing', () => {
    const src = readFileSync('lib/mailchimp-overview.ts', 'utf8')
    expect(src).toMatch(/from\('mailchimp_sent'\)\.select\('sent_at'\)/)
    expect(readFileSync('lib/mailchimp-live.ts', 'utf8')).toMatch(/sent_at: touched\.has\(e\) \? stampIso\(\) : \(sentByEmail\.get\(e\)\?\.sent_at \?\? null\)/)
  })
})

describe('the on-demand run (app/api/mailchimp/live-run): a dry run first, Test Location only', () => {
  it('a dry run writes NOTHING — not to Mailchimp, not to Bee Hub — and the changes stay for the real run', async () => {
    world([lead('A', { project_type: 'Moving' }), lead('B')], { partners: [partner('P', { network_types: ['vendor'] })] })
    mark('lead', 'A'); mark('lead', 'B'); mark('partner', 'P')
    const mc = mailchimp({ 'b@example.com': { status: 'subscribed' } })
    const before = JSON.stringify(T)
    const r = await runLiveSync(mc.deps(NOW, { dryRun: true }))
    expect(mc.writes()).toEqual([])
    expect(JSON.stringify(T)).toBe(before)
    expect(r.dryRun).toBe(true)
    expect(r.journeys).toEqual({ readable: true, signupLive: [], tagLive: [], otherLive: [] })
    const by = Object.fromEntries(r.preview!.map((l) => [l.email, l]))
    expect(by['a@example.com']).toMatchObject({ action: 'add', inMailchimpNow: 'not there', names: { FNAME: 'P', LNAME: 'A' }, tagAdds: [B('Never'), B('Nurturing'), 'Moving'] })
    expect(by['b@example.com']).toMatchObject({ action: 'already_there', inMailchimpNow: 'subscribed' })
    expect(by['p@partner.com']).toMatchObject({ action: 'add', tagAdds: [NETWORK_TAG, VENDOR_TAG] })
    // and the real run afterwards does what the dry run said
    const real = await runLiveSync(mc.deps(NOW + MIN))
    expect(real.added).toBe(2)
    expect(mc.tagsOf('a@example.com')).toEqual([B('Never'), B('Nurturing'), 'Moving'].sort())
  })
  it('a dry run shows a live sign-up journey holding the adds, and a tag a journey starts on held', async () => {
    world([lead('A', { project_type: 'Moving' })]); mark('lead', 'A')
    const mc = mailchimp(); mc.s.live = ['Welcome']; mc.s.tagFlows = ['Moving']
    const r = await runLiveSync(mc.deps(NOW, { dryRun: true }))
    expect(r.journeys).toMatchObject({ readable: true, signupLive: ['Welcome'], tagLive: ['moving'] })
    expect(r.preview![0]).toMatchObject({ action: 'held', held: 'signup_flows_live', tagsHeld: ['Moving'] })
    expect(mc.writes()).toEqual([])
  })
  it('a dry run of a bin shows the archive; of a name change, the new name', async () => {
    world([lead('A'), lead('C')]); mark('lead', 'A'); mark('lead', 'C')
    const mc = mailchimp()
    await runLiveSync(mc.deps())
    leadRow('A').is_junk = true; leadRow('C').first_name = 'Cara'; mark('lead', 'A', NOW + MIN); mark('lead', 'C', NOW + MIN); mc.s.calls.length = 0
    const r = await runLiveSync(mc.deps(NOW + MIN, { dryRun: true }))
    expect(mc.writes()).toEqual([])
    const by = Object.fromEntries(r.preview!.map((l) => [l.email, l]))
    expect(by['a@example.com'].action).toBe('archive')
    expect(by['c@example.com']).toMatchObject({ action: 'update', names: { FNAME: 'Cara' } })
  })
  it('onlyLocation: another location\'s changes are not looked at, not sent, and not taken off the list', async () => {
    const OTHER = '11111111-2222-3333-4444-555555555555'
    world([lead('A'), lead('Z', { location_uuid: OTHER })], { locations: [loc(), loc({ id: OTHER, location_id: 'loc_other_open' })] })
    mark('lead', 'A'); mark('lead', 'Z')
    const mc = mailchimp()
    const r = await runLiveSync(mc.deps(NOW, { onlyLocation: TEST_LOC, open: () => true }))
    expect(r.added).toBe(1)
    expect(mc.members.has('z@example.com')).toBe(false)
    expect(T.mailchimp_changes.map((c) => c.record_id)).toEqual(['Z'])
  })
})

describe('the dry run adds up, and never acts on what Mailchimp already shows (Kevin, 2026-12-10)', () => {
  it('every due record is either in a contact line or listed with its reason: the counts add up', async () => {
    world([
      lead('A'), lead('I'), lead('G', { mailchimp_choice: 'out' }), lead('J', { is_junk: true }), lead('E', { email: null }),
    ], { cards: [closedCard('A'), { id: 'o', client_id: 'I', stage: 'New Lead', closed_at: null, closed_reason: null }, closedCard('G'), closedCard('J'), closedCard('E')] })
    for (const id of ['A', 'I', 'G', 'J', 'E']) mark('lead', id)
    const mc = mailchimp()
    const r = await runLiveSync(mc.deps(NOW, { dryRun: true }))
    expect(r.accounted).toEqual({ due: 5, inPreview: 1, notListed: 4, otherLocations: 0, addsUp: true })
    const why = Object.fromEntries(r.notListed!.map((n) => [n.record, n.why]))
    expect(why).toEqual({ 'lead:I': 'still_in_inbox', 'lead:G': 'icon_greyed', 'lead:J': 'recycle_bin_never_sent', 'lead:E': 'no_email_never_sent' })
    expect(r.notListed!.find((n) => n.record === 'lead:J')!.words).toBe('In the Recycle Bin, and Bee Hub never sent them to Mailchimp, so there is nothing to archive.')
    expect(mc.writes()).toEqual([])
  })
  it('a record already up to date in Mailchimp is listed as "up to date", not silently dropped', async () => {
    world([lead('A')]); mark('lead', 'A')
    const mc = mailchimp()
    await runLiveSync(mc.deps())
    mark('lead', 'A', NOW + MIN)
    const r = await runLiveSync(mc.deps(NOW + MIN, { dryRun: true }))
    expect(r.notListed).toEqual([{ record: 'lead:A', email: 'a@example.com', why: 'up_to_date', words: 'Already in Mailchimp exactly as Bee Hub would send them. Nothing to send.' }])
    expect(r.accounted!.addsUp).toBe(true)
  })
  it('a record sharing its address with a greyed one is listed as such, not as "up to date"', async () => {
    world([lead('A', { email: 'same@x.com' }), lead('G', { email: 'same@x.com', mailchimp_choice: 'out' })]); mark('lead', 'A'); mark('lead', 'G')
    const r = await runLiveSync(mailchimp().deps(NOW, { dryRun: true }))
    expect(Object.fromEntries(r.notListed!.map((n) => [n.record, n.why]))).toEqual({ 'lead:A': 'shares_address_left_alone', 'lead:G': 'icon_greyed' })
  })
  it('the counters on a dry run say what the real run would do', async () => {
    world([lead('A', { project_type: 'Moving' }), lead('B')]); mark('lead', 'A'); mark('lead', 'B')
    const mc = mailchimp({ 'b@example.com': { status: 'subscribed' } })
    const dry = await runLiveSync(mc.deps(NOW, { dryRun: true }))
    expect(dry).toMatchObject({ added: 1, updated: 1, archived: 0, held: 0, tagsAdded: 3 + 2 })
    const real = await runLiveSync(mc.deps(NOW + MIN))
    expect(real.added).toBe(dry.added)
  })
  it('said no, but Mailchimp already has them unsubscribed: nothing is written, on a dry run or a real one', async () => {
    world([lead('F', { marketing_opt_out: true })]); mark('lead', 'F')
    const mc = mailchimp({ 'f@example.com': { status: 'unsubscribed' } })
    const dry = await runLiveSync(mc.deps(NOW, { dryRun: true }))
    expect(dry.preview![0]).toMatchObject({ action: 'nothing_to_do', inMailchimpNow: 'unsubscribed' })
    expect(dry.unsubscribed).toBe(0)
    const real = await runLiveSync(mc.deps(NOW + MIN))
    expect(mc.writes()).toEqual([])
    expect(real.unsubscribed).toBe(0)
    expect(sent('f@example.com')!.status).toBe('unsubscribed')
    expect(T.mailchimp_changes).toEqual([])
  })
  it('said no and not in Mailchimp at all: nothing is written either', async () => {
    world([lead('F', { marketing_opt_out: true })]); mark('lead', 'F')
    const mc = mailchimp()
    await runLiveSync(mc.deps())
    expect(mc.writes()).toEqual([])
    expect(sent('f@example.com')!.status).toBe('absent')
  })
})

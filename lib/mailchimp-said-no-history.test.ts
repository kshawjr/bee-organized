// lib/mailchimp-said-no-history.test.ts — the full read of old unsubscribes
// at connect (Kevin, 2026-12-10). The pins:
//   · Every old unsubscribe and cleaned contact is read once at connect
//   · The first sync cannot start before that read has finished
//   · A failed or partial read holds the first sync rather than sending
// And the routing is the catch-up's own: unsubscribed → no-marketing list
// (partners through partner_send_block_reason), cleaned → the refused list,
// never no-marketing; anything else (archived) → nothing.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'

const W = vi.hoisted(() => ({ T: {} as Record<string, any[]>, rpcs: [] as Array<{ name: string; args: any }>, failWrite: '' as string, locReadFails: false }))
vi.mock('./supabase-service', () => ({ get supabaseService() { return fakeDb() } }))
vi.mock('@/lib/supabase-service', () => ({ get supabaseService() { return fakeDb() } }))

import { readSaidNoHistory, saidNoHistoryState, historyDone, SAID_NO_READ_PENDING_WORDS } from './mailchimp-said-no'
import { syncWebsiteLeadsToMailchimp } from './mailchimp-sync'
import { runLiveSync } from './mailchimp-live'

const LOC = 'a8fe17f6-fd16-4ed3-8730-550a65d69ad6'
const NOW = new Date('2026-12-10T18:00:00Z').getTime()
const loc = { id: LOC, listId: 'aud1', token: 'tok-abcdefghijklmnop', prefix: 'us1' }
const key = (e: any) => String(e || '').trim().toLowerCase()

function fakeDb(): any {
  const T = W.T
  const from = (table: string) => {
    const f: Array<(r: any) => boolean> = []
    let op = 'select', patch: any = null, row: any = null, single = false, head = false
    const rows = () => (T[table] ||= []).filter((r) => f.every((g) => g(r)))
    const q: any = {
      select: (_c?: string, o?: any) => { if (o?.head) head = true; return q }, order: () => q, limit: () => q, lte: () => q, not: () => q,
      eq: (c: string, v: any) => { f.push((r) => r[c] === v); return q },
      in: (c: string, v: any[]) => { f.push((r) => v.includes(r[c])); return q },
      is: (c: string, v: any) => { f.push((r) => (r[c] ?? null) === v); return q },
      update: (p: any) => { op = 'update'; patch = p; return q },
      insert: (r: any) => { op = 'insert'; row = r; return q },
      maybeSingle: () => { single = true; return q },
      then: (ok: any, bad: any) => {
        const fail = W.failWrite && W.failWrite === `${op}:${table}`
        if (fail) return Promise.resolve({ data: null, error: { message: 'write failed' } }).then(ok, bad)
        if (table === 'locations' && op === 'select' && W.locReadFails) return Promise.resolve({ data: null, error: { code: '42703', message: 'column locations.mailchimp_said_no_read_at does not exist' } }).then(ok, bad)
        if (op === 'update') { const hit = rows(); for (const r of hit) Object.assign(r, patch); return Promise.resolve({ data: hit.map((r) => ({ id: r.id })), error: null }).then(ok, bad) }
        if (op === 'insert') { (T[table] ||= []).push({ ...row }); return Promise.resolve({ error: null }).then(ok, bad) }
        if (head) return Promise.resolve({ count: rows().length, error: null }).then(ok, bad)
        return Promise.resolve({ data: single ? rows()[0] ?? null : rows().map((r) => ({ ...r })), error: null }).then(ok, bad)
      },
    }
    return q
  }
  const rpc = async (name: string, args: any) => {
    W.rpcs.push({ name, args })
    if (name === 'marketing_address_said_no') return { data: (T.marketing_unsubscribes || []).some((u) => u.email_normalized === key(args.p_email) && !u.reversed_at), error: null }
    if (name === 'marketing_unsubscribe_from_mailchimp') {
      if (W.failWrite === 'rpc:marketing_unsubscribe_from_mailchimp') return { data: null, error: { message: 'write failed' } }
      if ((T.marketing_unsubscribes || []).some((u) => u.email_normalized === key(args.p_email) && !u.reversed_at)) return { data: false, error: null }
      ;(T.marketing_unsubscribes ||= []).push({ email_normalized: key(args.p_email), source: 'mailchimp', location_id: args.p_location })
      return { data: true, error: null }
    }
    if (name === 'mailchimp_records_for') return { data: [
      ...(T.leads || []).filter((l) => l.location_uuid === args.p_location && args.p_keys.includes(key(l.email))).map((l) => ({ kind: 'lead', record_id: l.id })),
      ...(T.partners || []).filter((p) => p.location_id === args.p_location && args.p_keys.includes(key(p.email))).map((p) => ({ kind: 'partner', record_id: p.id })),
    ], error: null }
    if (name === 'partner_unsubscribe_from_mailchimp') {
      let n = 0
      for (const p of T.partners || []) if (p.location_id === args.p_location && !p.deleted_at && key(p.email) === key(args.p_email) && !p.unsubscribed_at) { p.unsubscribed_at = new Date(NOW).toISOString(); n++ }
      return { data: n, error: null }
    }
    if (name === 'partner_send_block_reason') {
      const p = (T.partners || []).find((x) => x.id === args.p_partner_id)
      return { data: p?.unsubscribed_at ? 'unsubscribed' : null, error: null }
    }
    return { data: null, error: null }
  }
  return { from, rpc }
}

// Mailchimp: the FULL members lists by status (no since_last_changed), 1000 a page.
function mailchimp(members: Record<string, string>, opts: { failPage?: string } = {}) {
  const calls: Array<{ method: string; url: string }> = []
  const fetchImpl = async (url: string, init: any) => {
    calls.push({ method: init.method, url })
    const ok = (b: any, status = 200) => ({ status, text: async () => JSON.stringify(b), headers: { get: () => null } })
    if (init.method !== 'GET') return ok({})
    const m = url.match(/\/members\?status=(\w+)&count=(\d+)&offset=(\d+)/)
    if (m) {
      if (opts.failPage && url.includes(opts.failPage)) return ok({ detail: 'down' }, 500)
      // Mailchimp lists the member's own status; 'archived' is never in an unsubscribed list, but test that we use the row's status anyway.
      const all = Object.entries(members).filter(([, s]) => s === m[1] || (m[1] === 'unsubscribed' && s === 'archived-in-unsub-list'))
      const page = all.slice(Number(m[3]), Number(m[3]) + Number(m[2])).map(([e, s]) => ({ email_address: e, status: s === 'archived-in-unsub-list' ? 'archived' : s }))
      return ok({ members: page, total_items: all.length })
    }
    return ok({}, 404)
  }
  return { calls, fetchImpl, deps: { fetchImpl: fetchImpl as any, sleep: async () => {}, now: () => NOW } }
}
const locRow = (over: any = {}) => ({ id: LOC, location_id: 'loc_test', mailchimp_connected: true, mailchimp_access_token: loc.token, mailchimp_server_prefix: 'us1', mailchimp_list_id: 'aud1', mailchimp_list_name: 'Friends', mailchimp_sync_live: true, mailchimp_first_sync_at: null, mailchimp_connected_at: '2026-12-10T16:00:00.000Z', mailchimp_said_no_read_at: null, mailchimp_said_no_read_list: null, ...over })
const said = () => W.rpcs.filter((r) => r.name === 'marketing_unsubscribe_from_mailchimp')
beforeEach(() => { W.T = { locations: [locRow()], leads: [], partners: [], marketing_unsubscribes: [], mailchimp_refusals: [] }; W.rpcs.length = 0; W.failWrite = ''; W.locReadFails = false })

describe('every old unsubscribe and cleaned contact is read once at connect', () => {
  it('the WHOLE lists, every page — not the last 7 days — and each routed as the catch-up routes it', async () => {
    const members: Record<string, string> = {}
    for (let i = 0; i < 2300; i++) members[`u${i}@x.com`] = 'unsubscribed'   // three pages
    members['bounce@x.com'] = 'cleaned'
    members['fine@x.com'] = 'subscribed'
    const mc = mailchimp(members)
    const r = await readSaidNoHistory(loc, mc.deps)
    expect(r).toMatchObject({ complete: true, unsubscribedInMailchimp: 2300, cleanedInMailchimp: 1, saidNo: 2300, bounced: 1, notSaved: 0, pages: 4 })
    // No "since" anywhere: the full history.
    expect(mc.calls.every((c) => !/since_last_changed/.test(c.url))).toBe(true)
    expect(mc.calls.map((c) => c.url.replace(/^.*members\?/, ''))).toEqual([
      'status=unsubscribed&count=1000&offset=0&fields=total_items,members.email_address,members.status',
      'status=unsubscribed&count=1000&offset=1000&fields=total_items,members.email_address,members.status',
      'status=unsubscribed&count=1000&offset=2000&fields=total_items,members.email_address,members.status',
      'status=cleaned&count=1000&offset=0&fields=total_items,members.email_address,members.status',
    ])
    expect(mc.calls.every((c) => c.method === 'GET')).toBe(true)               // nothing written to Mailchimp
    // unsubscribed → the no-marketing list (the import's own path)
    expect(W.T.marketing_unsubscribes.map((u) => u.email_normalized)).toHaveLength(2300)
    // cleaned → the refused list, held, NEVER the no-marketing list
    expect(W.T.mailchimp_refusals).toEqual([expect.objectContaining({ location_id: LOC, email_key: 'bounce@x.com', kind: 'invalid', mailchimp_code: 'cleaned', held: true })])
    expect(W.T.marketing_unsubscribes.some((u) => u.email_normalized === 'bounce@x.com')).toBe(false)
    expect(W.T.marketing_unsubscribes.some((u) => u.email_normalized === 'fine@x.com')).toBe(false)
    // and recorded as done, for THIS audience, dated when the read started
    expect(W.T.locations[0]).toMatchObject({ mailchimp_said_no_read_at: new Date(NOW).toISOString(), mailchimp_said_no_read_list: 'aud1' })
  })
  it('a contact listed with any status but unsubscribed or cleaned (archived — Bee Hub\'s grey icon) → nothing', async () => {
    const mc = mailchimp({ 'grey@x.com': 'archived-in-unsub-list' })
    const r = await readSaidNoHistory(loc, mc.deps)
    expect(r).toMatchObject({ complete: true, saidNo: 0 })
    expect(said()).toEqual([])
    expect(W.T.marketing_unsubscribes).toEqual([])
  })
  it('already on the right list → no write at all (so a second read is fast)', async () => {
    W.T.marketing_unsubscribes.push({ email_normalized: 'old@x.com', reversed_at: null })
    W.T.mailchimp_refusals.push({ location_id: LOC, email_key: 'gone@x.com', kind: 'invalid', mailchimp_code: 'cleaned', held: true, retry_requested_at: null })
    const r = await readSaidNoHistory(loc, mailchimp({ 'old@x.com': 'unsubscribed', 'gone@x.com': 'cleaned' }).deps)
    expect(r).toMatchObject({ complete: true, alreadyNo: 1, alreadyBounced: 1, saidNo: 0, bounced: 0 })
    expect(said()).toEqual([])
    expect(W.T.mailchimp_refusals).toHaveLength(1)
  })
  it('a partner here whose address is already on the no-marketing list is still checked through partner_send_block_reason', async () => {
    W.T.marketing_unsubscribes.push({ email_normalized: 'pat@p.com', reversed_at: null })
    W.T.partners.push({ id: 'p1', location_id: LOC, email: 'Pat@P.com', deleted_at: null, unsubscribed_at: null })
    const r = await readSaidNoHistory(loc, mailchimp({ 'pat@p.com': 'unsubscribed' }).deps)
    expect(r.complete).toBe(true)
    expect(W.rpcs.map((x) => x.name)).toContain('partner_unsubscribe_from_mailchimp')
    expect(W.rpcs.filter((x) => x.name === 'partner_send_block_reason').length).toBeGreaterThan(0)
    expect(W.T.partners[0].unsubscribed_at).not.toBeNull()
  })
  it('a dry run writes nothing and records nothing as done', async () => {
    const r = await readSaidNoHistory(loc, { ...mailchimp({ 'a@x.com': 'unsubscribed', 'b@x.com': 'cleaned' }).deps, dryRun: true })
    expect(r).toMatchObject({ complete: true, saidNo: 1, bounced: 1 })
    expect([W.T.marketing_unsubscribes, W.T.mailchimp_refusals]).toEqual([[], []])
    expect(W.T.locations[0].mailchimp_said_no_read_at).toBeNull()
  })
})

describe('a failed or partial read holds the first sync rather than sending', () => {
  it('a page Mailchimp will not give → not complete, not recorded as done', async () => {
    const r = await readSaidNoHistory(loc, mailchimp({ 'a@x.com': 'unsubscribed' }, { failPage: 'status=cleaned' }).deps)
    expect(r).toMatchObject({ complete: false, reason: 'mailchimp_unreadable' })
    expect(W.T.locations[0].mailchimp_said_no_read_at).toBeNull()
  })
  it('out of time → not complete, not recorded; what was written stays, and the next read skips it', async () => {
    const members: Record<string, string> = {}
    for (let i = 0; i < 1500; i++) members[`u${i}@x.com`] = 'unsubscribed'
    let t = NOW
    const mc = mailchimp(members)
    const r = await readSaidNoHistory(loc, { ...mc.deps, now: () => (t += 100), budgetMs: 5_000 })
    expect(r).toMatchObject({ complete: false, reason: 'time' })
    expect(W.T.locations[0].mailchimp_said_no_read_at).toBeNull()
    const firstPass = W.T.marketing_unsubscribes.length
    expect(firstPass).toBeGreaterThan(0)
    const again = await readSaidNoHistory(loc, mc.deps)
    expect(again).toMatchObject({ complete: true, alreadyNo: firstPass, saidNo: 1500 - firstPass })
  })
  it('one write that does not land → not complete, not recorded', async () => {
    W.failWrite = 'rpc:marketing_unsubscribe_from_mailchimp'
    const r = await readSaidNoHistory(loc, mailchimp({ 'a@x.com': 'unsubscribed' }).deps)
    expect(r).toMatchObject({ complete: false, reason: 'not_saved', notSaved: 1 })
    expect(W.T.locations[0].mailchimp_said_no_read_at).toBeNull()
  })
  it('a bounce that cannot be written → not complete', async () => {
    W.failWrite = 'insert:mailchimp_refusals'
    const r = await readSaidNoHistory(loc, mailchimp({ 'b@x.com': 'cleaned' }).deps)
    expect(r).toMatchObject({ complete: false, reason: 'not_saved' })
  })
  it('the "done" mark cannot be saved (the migration not run) → not complete', async () => {
    W.failWrite = 'update:locations'
    const r = await readSaidNoHistory(loc, mailchimp({}).deps)
    expect(r).toMatchObject({ complete: false, reason: 'stamp_not_saved' })
  })
  it('the owner switched audience while it read → not recorded for the new one', async () => {
    W.T.locations[0].mailchimp_list_id = 'aud2'
    const r = await readSaidNoHistory(loc, mailchimp({}).deps)
    expect(r).toMatchObject({ complete: false, reason: 'audience_changed' })
    expect(W.T.locations[0].mailchimp_said_no_read_at).toBeNull()
  })
})

describe('"done" means this connection and this audience', () => {
  const done = { mailchimp_list_id: 'aud1', mailchimp_connected_at: '2026-12-10T16:00:00.000Z', mailchimp_said_no_read_at: '2026-12-10T16:05:00.000Z', mailchimp_said_no_read_list: 'aud1' }
  it('read for this audience after this connection → done', () => expect(historyDone(done)).toBe(true))
  it('never read → not done', () => expect(historyDone({ ...done, mailchimp_said_no_read_at: null })).toBe(false))
  it('read for another audience (the owner chose a new one) → not done', () => expect(historyDone({ ...done, mailchimp_list_id: 'aud2' })).toBe(false))
  it('read before a reconnect → not done (a reconnect reads again)', () => expect(historyDone({ ...done, mailchimp_connected_at: '2026-12-10T17:00:00.000Z' })).toBe(false))
  it('the columns cannot be read (migration not run) → "unreadable", never "done"', async () => {
    W.locReadFails = true
    expect(await saidNoHistoryState(fakeDb(), LOC)).toBe('unreadable')
  })
})

describe('the first sync cannot start before that read has finished', () => {
  const run = (mc: ReturnType<typeof mailchimp>) => syncWebsiteLeadsToMailchimp(LOC, { confirm: null }, { db: fakeDb(), fetchImpl: mc.fetchImpl as any, sleep: async () => {}, now: () => NOW,
    readFlowsImpl: async () => { throw new Error('the flows must not even be read while held') }, loadReviewImpl: async () => { throw new Error('nothing may be read while held') } })
  it('not read → refused said_no_read_pending, with the owner\'s words; Mailchimp never asked', async () => {
    const mc = mailchimp({})
    const r = await run(mc)
    expect(r).toMatchObject({ ran: false, reason: 'said_no_read_pending', words: SAID_NO_READ_PENDING_WORDS })
    expect(mc.calls).toEqual([])
  })
  it('read for another audience, or before a reconnect → refused the same', async () => {
    W.T.locations[0] = locRow({ mailchimp_said_no_read_at: '2026-12-10T16:05:00.000Z', mailchimp_said_no_read_list: 'aud-old' })
    expect(await run(mailchimp({}))).toMatchObject({ reason: 'said_no_read_pending' })
    W.T.locations[0] = locRow({ mailchimp_said_no_read_at: '2026-12-10T15:00:00.000Z', mailchimp_said_no_read_list: 'aud1' })
    expect(await run(mailchimp({}))).toMatchObject({ reason: 'said_no_read_pending' })
  })
  it('unreadable (the migration not run) → refused the same, never sent', async () => {
    // Only the "done" mark is unreadable; the location itself reads fine.
    const mc = mailchimp({})
    const r = await syncWebsiteLeadsToMailchimp(LOC, { confirm: null }, { db: fakeDb(), fetchImpl: mc.fetchImpl as any, sleep: async () => {}, now: () => NOW,
      historyStateImpl: async () => 'unreadable',
      readFlowsImpl: async () => { throw new Error('the flows must not even be read while held') }, loadReviewImpl: async () => { throw new Error('nothing may be read while held') } })
    expect(r).toMatchObject({ ran: false, reason: 'said_no_read_pending', words: SAID_NO_READ_PENDING_WORDS })
    expect(mc.calls).toEqual([])
  })
  it('read → the hold lifts (the sync goes on to its own checks)', async () => {
    W.T.locations[0] = locRow({ mailchimp_said_no_read_at: '2026-12-10T16:05:00.000Z', mailchimp_said_no_read_list: 'aud1' })
    await expect(run(mailchimp({}))).rejects.toThrow('the flows must not even be read while held')
  })
  it('a location whose first sync already finished is not held (the 7-day catch-up covers it)', async () => {
    W.T.locations[0] = locRow({ mailchimp_first_sync_at: '2026-12-01T00:00:00.000Z' })
    await expect(run(mailchimp({}))).rejects.toThrow('the flows must not even be read while held')
  })
  it('the hold sits before the flows, the review and every Mailchimp write in the engine', () => {
    const src = readFileSync('lib/mailchimp-sync.ts', 'utf8')
    const hold = src.indexOf("return refuse('said_no_read_pending'")
    expect(hold).toBeGreaterThan(0)
    expect(hold).toBeLessThan(src.indexOf('const flows = await readNowFlows()'))
    expect(hold).toBeLessThan(src.indexOf('await reviewOf('))
  })
  it('the owner sees why, on the finish screen, in plain words', async () => {
    const { finishLines } = await import('./mailchimp-guided')
    const { outgoing } = finishLines(null, { ran: false, reason: 'said_no_read_pending', words: SAID_NO_READ_PENDING_WORDS }, 'Friends')
    expect(outgoing).toEqual([{ tone: 'amber', text: SAID_NO_READ_PENDING_WORDS }])
  })
})

describe('where the read runs', () => {
  it('the 15-minute run reads a location that has not been read, and records it done', async () => {
    W.T.mailchimp_changes = []
    const mc = mailchimp({ 'a@x.com': 'unsubscribed' })
    const fetchImpl = async (url: string, init: any) => url.includes('/webhooks') ? { status: 200, text: async () => JSON.stringify({ webhooks: [] }), headers: { get: () => null } } : mc.fetchImpl(url, init)
    const r = await runLiveSync({ db: fakeDb(), fetchImpl: fetchImpl as any, sleep: async () => {}, now: () => NOW, saidNoLocations: [LOC], open: () => true, dryRun: false })
    expect(r.saidNoHistory![LOC]).toMatchObject({ complete: true, saidNo: 1 })
    expect(W.T.locations[0].mailchimp_said_no_read_list).toBe('aud1')
    // …and not again once it is done
    const again = await runLiveSync({ db: fakeDb(), fetchImpl: fetchImpl as any, sleep: async () => {}, now: () => NOW + 900e3, saidNoLocations: [LOC], open: () => true })
    expect(again.saidNoHistory![LOC]).toBeUndefined()
  })
  it('choosing the audience starts it, after saving the audience and making its notification', () => {
    const src = readFileSync('app/api/mailchimp/audiences/route.ts', 'utf8')
    const save = src.indexOf('await saveAudience(')
    const notify = src.indexOf('await ensureNotification(')
    const read = src.indexOf('await readSaidNoHistory({ id: g.locationUuid, listId: chosen.id')
    expect(save).toBeGreaterThan(0)
    expect(notify).toBeGreaterThan(save)
    expect(read).toBeGreaterThan(notify)
    expect(src).toMatch(/export const maxDuration = 60/)
  })
})

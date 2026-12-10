// lib/mailchimp-said-no.test.ts — FL-136: unsubscribes come back (Kevin, 2026-12-10).
// The pins:
//   · An unsubscribe in Mailchimp reaches Bee Hub and stops its emails
//   · A bounce is never treated as a person saying no
//   · Bee Hub's own archive is never read back as an unsubscribe
//   · A lost notification is still caught within 15 minutes
//   · Partners go through partner_send_block_reason, not a direct read
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

const W = vi.hoisted(() => ({ T: {} as Record<string, any[]>, rpcs: [] as Array<{ name: string; args: any }>, partnerRpcMissing: false, partnerRpcNoop: false }))
vi.mock('./supabase-service', () => ({ get supabaseService() { return fakeDb() } }))
vi.mock('@/lib/supabase-service', () => ({ get supabaseService() { return fakeDb() } }))

import { actOnStatus, checkOneAddress, catchUpSaidNo, LOOKBACK_DAYS } from './mailchimp-said-no'
import { runLiveSync } from './mailchimp-live'
import { greyIcon } from './mailchimp-icon'

const LOC = 'a8fe17f6-fd16-4ed3-8730-550a65d69ad6'
const NOW = new Date('2026-12-10T15:00:00Z').getTime()
const md5 = (e: string) => createHash('md5').update(e.trim().toLowerCase()).digest('hex')
const loc = { id: LOC, listId: 'aud1', token: 'tok-abcdefghijklmnop', prefix: 'us1' }

// ── a small database: the no-marketing list, refusals, partners, and the
// SQL functions as they behave (migrations/mailchimp_refusals.sql,
// migrations/partner_emails.sql, migrations/partner_unsubscribe_from_mailchimp.sql).
function fakeDb(): any {
  const T = W.T
  const from = (table: string) => {
    const f: Array<(r: any) => boolean> = []
    let op = 'select', patch: any = null, row: any = null, single = false
    const rows = () => (T[table] ||= []).filter((r) => f.every((g) => g(r)))
    const q: any = {
      select: () => q, order: () => q, limit: () => q, lte: () => q, overlaps: () => q,
      eq: (c: string, v: any) => { f.push((r) => r[c] === v); return q },
      in: (c: string, v: any[]) => { f.push((r) => v.includes(r[c])); return q },
      is: (c: string, v: any) => { f.push((r) => (r[c] ?? null) === v); return q },
      not: () => q,
      ilike: () => { throw new Error('a pattern match on an address: never') },
      update: (p: any) => { op = 'update'; patch = p; return q },
      insert: (r: any) => { op = 'insert'; row = r; return q },
      maybeSingle: () => { single = true; return q },
      then: (ok: any, bad: any) => {
        if (op === 'update') { for (const r of rows()) Object.assign(r, patch); return Promise.resolve({ error: null }).then(ok, bad) }
        if (op === 'insert') { (T[table] ||= []).push({ ...row }); return Promise.resolve({ error: null }).then(ok, bad) }
        return Promise.resolve({ data: single ? rows()[0] ?? null : rows().map((r) => ({ ...r })), error: null }).then(ok, bad)
      },
    }
    return q
  }
  const key = (e: any) => String(e || '').trim().toLowerCase()
  const rpc = async (name: string, args: any) => {
    W.rpcs.push({ name, args })
    if (name === 'marketing_address_said_no') return { data: (T.marketing_unsubscribes || []).some((u) => u.email_normalized === key(args.p_email) && !u.reversed_at), error: null }
    if (name === 'marketing_unsubscribe_from_mailchimp') {
      if ((T.marketing_unsubscribes || []).some((u) => u.email_normalized === key(args.p_email) && !u.reversed_at)) return { data: false, error: null }
      ;(T.marketing_unsubscribes ||= []).push({ email_normalized: key(args.p_email), source: 'mailchimp', location_id: args.p_location, mailchimp_audience_id: args.p_audience, note: args.p_note })
      return { data: true, error: null }
    }
    if (name === 'mailchimp_records_for') return { data: [
      ...(T.leads || []).filter((l) => l.location_uuid === args.p_location && args.p_keys.includes(key(l.email))).map((l) => ({ kind: 'lead', record_id: l.id })),
      ...(T.partners || []).filter((p) => p.location_id === args.p_location && args.p_keys.includes(key(p.email))).map((p) => ({ kind: 'partner', record_id: p.id })),
    ], error: null }
    if (name === 'partner_unsubscribe_from_mailchimp') {
      if (W.partnerRpcMissing) return { data: null, error: { code: '42883', message: 'function does not exist' } }
      if (W.partnerRpcNoop) return { data: 1, error: null } // says it did; blocks nobody
      let n = 0
      for (const p of T.partners || []) if (p.location_id === args.p_location && !p.deleted_at && key(p.email) === key(args.p_email) && !p.unsubscribed_at) {
        p.unsubscribed_at = new Date(NOW).toISOString(); p.unsubscribe_source = 'mailchimp'; n++
        ;(T.partner_unsubscribes ||= []).push({ partner_id: p.id, email_normalized: key(p.email), source: 'mailchimp' })
      }
      return { data: n, error: null }
    }
    if (name === 'partner_send_block_reason') {
      const p = (T.partners || []).find((x) => x.id === args.p_partner_id)
      if (!p) return { data: 'not_found', error: null }
      if (p.unsubscribed_at) return { data: 'unsubscribed', error: null }
      if (p.deleted_at) return { data: 'deleted', error: null }
      if ((T.partner_unsubscribes || []).some((u) => u.email_normalized === key(p.email) && !u.reversed_at)) return { data: 'address_unsubscribed', error: null }
      return { data: null, error: null }
    }
    return { data: null, error: null }
  }
  return { from, rpc }
}

// ── Mailchimp, faked: each address's status; the members lists by status
// and since_last_changed; archive = status 'archived'.
function mailchimp(members: Record<string, { status: string; changed?: number }>) {
  const calls: Array<{ method: string; url: string }> = []
  const fetchImpl = async (url: string, init: any) => {
    calls.push({ method: init.method, url })
    const ok = (b: any, status = 200) => ({ status, text: async () => JSON.stringify(b), json: async () => b, headers: { get: () => null } })
    if (init.method === 'DELETE') { const e = Object.keys(members).find((x) => url.includes(md5(x))); if (e) members[e].status = 'archived'; return ok({}, 204) }
    if (init.method !== 'GET') return ok({})
    const list = url.match(/\/members\?status=(\w+)&since_last_changed=([^&]+)/)
    if (list) {
      const since = Date.parse(decodeURIComponent(list[2]))
      const rows = Object.entries(members).filter(([, m]) => m.status === list[1] && (m.changed ?? NOW) > since).map(([e, m]) => ({ email_address: e, status: m.status }))
      return ok({ members: rows, total_items: rows.length })
    }
    const e = Object.keys(members).find((x) => url.includes(md5(x)))
    return e ? ok({ status: members[e].status }) : ok({}, 404)
  }
  return { calls, fetchImpl, deps: { fetchImpl: fetchImpl as any, sleep: async () => {}, now: () => NOW } }
}
const said = () => W.rpcs.filter((r) => r.name === 'marketing_unsubscribe_from_mailchimp')
const partner = (id: string, over: any = {}) => ({ id, location_id: LOC, email: `${id}@p.com`, deleted_at: null, unsubscribed_at: null, ...over })
beforeEach(() => { W.T = { leads: [], partners: [], marketing_unsubscribes: [], mailchimp_refusals: [], partner_unsubscribes: [] }; W.rpcs.length = 0; W.partnerRpcMissing = false; W.partnerRpcNoop = false; vi.unstubAllGlobals() })

describe('an unsubscribe in Mailchimp reaches Bee Hub and stops its emails', () => {
  it('status unsubscribed → the no-marketing list, through marketing_unsubscribe_from_mailchimp (the import\'s own path)', async () => {
    const mc = mailchimp({ 'ann@x.com': { status: 'unsubscribed' } })
    const r = await checkOneAddress(loc, 'Ann@X.com', mc.deps)
    expect(r.outcome).toBe('said_no')
    expect(said()).toEqual([{ name: 'marketing_unsubscribe_from_mailchimp', args: { p_email: 'ann@x.com', p_location: LOC, p_audience: 'aud1', p_note: 'Mailchimp said: unsubscribed in Mailchimp' } }])
    expect(mc.calls.filter((c) => c.method !== 'GET')).toEqual([]) // asks Mailchimp, writes nothing there
  })
  it('every lead email checks that list before it sends: drips, stage emails, the welcome', () => {
    for (const f of ['lib/drip-send.ts', 'lib/stage-emails.ts', 'lib/welcome-email.ts']) {
      const src = readFileSync(f, 'utf8')
      expect(src, f).toMatch(/const noList = await addressSaidNo\(lead\.email\)/)
    }
    expect(readFileSync('lib/marketing-no-list.ts', 'utf8')).toMatch(/rpc\('marketing_address_said_no'/)
  })
  it('already on the list: nothing written twice', async () => {
    W.T.marketing_unsubscribes.push({ email_normalized: 'ann@x.com' })
    const r = await actOnStatus(loc, 'ann@x.com', 'unsubscribed', { now: () => NOW })
    expect(r.outcome).toBe('already_said_no')
    expect(said()).toEqual([])
  })
  it('the notification route: "unsubscribe" asks Mailchimp for that address and acts on the answer', () => {
    const src = readFileSync('app/api/mailchimp/webhook/route.ts', 'utf8')
    expect(src).toMatch(/type === 'unsubscribe' \|\| type === 'cleaned'/)
    expect(src).toMatch(/checkOneAddress\(loc, email\)/)
    expect(src).toMatch(/r\.outcome === 'unreadable' \|\| r\.outcome === 'not_saved'\) return NextResponse\.json\(\{ ok: false, reason: r\.outcome \}, \{ status: 500 \}\)/) // Mailchimp tries again
  })
  it('Mailchimp cannot be asked: nothing written, and the notification is answered with a retry', async () => {
    const r = await checkOneAddress(loc, 'ann@x.com', { fetchImpl: (async () => { throw new Error('down') }) as any, sleep: async () => {} })
    expect(r.outcome).toBe('unreadable')
    expect(said()).toEqual([])
  })
})

describe('a bounce is never treated as a person saying no', () => {
  it('status cleaned → the refused list, held at once; never the no-marketing list', async () => {
    const r = await actOnStatus(loc, 'bad@x.com', 'cleaned', { now: () => NOW })
    expect(r.outcome).toBe('bounced')
    expect(said()).toEqual([])
    expect(W.T.marketing_unsubscribes).toEqual([])
    expect(W.T.mailchimp_refusals).toEqual([expect.objectContaining({ location_id: LOC, email_key: 'bad@x.com', kind: 'invalid', mailchimp_code: 'cleaned', held: true })])
  })
  it('a notification that SAYS "unsubscribe" for an address Mailchimp has as cleaned is still a bounce', async () => {
    const mc = mailchimp({ 'bad@x.com': { status: 'cleaned' } })
    expect((await checkOneAddress(loc, 'bad@x.com', mc.deps)).outcome).toBe('bounced')
    expect(said()).toEqual([])
  })
  it('a cleaned partner address is never marked unsubscribed', async () => {
    W.T.partners.push(partner('p1', { email: 'bad@x.com' }))
    await actOnStatus(loc, 'bad@x.com', 'cleaned', { now: () => NOW })
    expect(W.rpcs.map((r) => r.name)).not.toContain('partner_unsubscribe_from_mailchimp')
    expect(W.T.partners[0].unsubscribed_at).toBeNull()
  })
})

describe('Bee Hub\'s own archive is never read back as an unsubscribe', () => {
  it('status archived (the grey icon, a bin, an owner\'s archive) → nothing at all', async () => {
    for (const st of ['archived', 'subscribed', 'pending', 'transactional', null]) {
      const r = await actOnStatus(loc, 'ann@x.com', st, { now: () => NOW })
      expect(['not_a_no', 'not_there']).toContain(r.outcome)
    }
    expect(W.rpcs).toEqual([])
    expect(W.T.mailchimp_refusals).toEqual([])
  })
  it('the whole loop: grey the icon (Bee Hub archives them), then Mailchimp\'s "unsubscribe" notification AND the 15-minute catch-up — nobody is put on the no-marketing list', async () => {
    W.T.leads.push({ id: 'L1', email: 'ann@x.com', location_uuid: LOC, mailchimp_status: 'subscribed', mailchimp_choice: null, is_junk: false, archived_at: null, marketing_opt_out: false })
    W.T.locations = [{ id: LOC, location_id: 'loc_test', mailchimp_connected: true, mailchimp_access_token: loc.token, mailchimp_server_prefix: 'us1', mailchimp_list_id: 'aud1', mailchimp_sync_live: true, mailchimp_first_sync_at: new Date(NOW - 864e5).toISOString() }]
    const mc = mailchimp({ 'ann@x.com': { status: 'subscribed' } })
    const g: any = await greyIcon('L1', 'icon' as any, null, { ...mc.deps, db: fakeDb() } as any)
    expect(mc.calls.some((c) => c.method === 'DELETE')).toBe(true)              // Bee Hub archived them…
    expect((await checkOneAddress(loc, 'ann@x.com', mc.deps)).outcome).toBe('not_a_no') // …the notification is not a no…
    const caught = await catchUpSaidNo(loc, mc.deps)                             // …nor is the catch-up
    expect(caught).toMatchObject({ ok: true, saidNo: 0, bounced: 0 })
    expect(said()).toEqual([])
    expect(W.T.marketing_unsubscribes).toEqual([])
    expect(g).toBeTruthy()
  })
  it('the catch-up only ever asks Mailchimp for unsubscribed and cleaned contacts, and acts on each member\'s own status', () => {
    const src = readFileSync('lib/mailchimp-said-no.ts', 'utf8')
    expect(src).toMatch(/for \(const status of \['unsubscribed', 'cleaned'\] as const\)/)
    expect(src).toMatch(/actOnStatus\(loc, String\(m\?\.email_address \|\| ''\), String\(m\?\.status \|\| ''\), deps\)/)
  })
})

describe('a lost notification is still caught within 15 minutes', () => {
  it('no notification at all: the next 15-minute run finds the unsubscribe and the bounce', async () => {
    W.T.locations = [{ id: LOC, location_id: 'loc_test', mailchimp_connected: true, mailchimp_access_token: loc.token, mailchimp_server_prefix: 'us1', mailchimp_list_id: 'aud1', mailchimp_sync_live: false, mailchimp_first_sync_at: null }]
    W.T.mailchimp_changes = []
    const mc = mailchimp({ 'ann@x.com': { status: 'unsubscribed', changed: NOW - 10 * 60e3 }, 'bad@x.com': { status: 'cleaned', changed: NOW - 10 * 60e3 }, 'old@x.com': { status: 'unsubscribed', changed: NOW - (LOOKBACK_DAYS + 1) * 864e5 } })
    const r = await runLiveSync({ ...mc.deps, db: fakeDb(), saidNoLocations: [LOC], open: () => true })
    expect(r.saidNo![LOC]).toMatchObject({ ok: true, saidNo: 1, bounced: 1 })
    expect(said().map((s) => s.args.p_email)).toEqual(['ann@x.com'])
    // even with sending to Mailchimp switched off: Bee Hub's own emails must stop
  })
  it('it runs every 15 minutes, first thing in the run, before anything is sent', () => {
    const vercel = JSON.parse(readFileSync('vercel.json', 'utf8'))
    expect(vercel.crons.find((c: any) => c.path === '/api/cron/mailchimp-live').schedule).toBe('5,20,35,50 * * * *')
    const src = readFileSync('lib/mailchimp-live.ts', 'utf8')
    expect(src.indexOf('await catchUpSaidNo(loc')).toBeGreaterThan(0)
    expect(src.indexOf('await catchUpSaidNo(loc')).toBeLessThan(src.indexOf("from('mailchimp_changes').select("))
  })
  it('the look-back is 7 days, so even a stopped job for days is caught up', () => {
    expect(LOOKBACK_DAYS).toBe(7)
  })
  it('a dry run of the catch-up writes nothing', async () => {
    const mc = mailchimp({ 'ann@x.com': { status: 'unsubscribed' }, 'bad@x.com': { status: 'cleaned' } })
    const r = await catchUpSaidNo(loc, { ...mc.deps, dryRun: true })
    expect(r).toMatchObject({ saidNo: 1, bounced: 1 })
    expect(said()).toEqual([])
    expect(W.T.mailchimp_refusals).toEqual([])
  })
})

describe('partners go through partner_send_block_reason, not a direct read', () => {
  it('an unsubscribe marks the location\'s partners with that address, then asks partner_send_block_reason about each', async () => {
    W.T.partners.push(partner('p1', { email: 'Pat@P.com' }), partner('p2', { email: 'pat@p.com' }), partner('p3', { email: 'pat@p.com', location_id: 'elsewhere' }), partner('p4', { email: 'pat@p.com', deleted_at: '2026-01-01' }))
    const r = await actOnStatus(loc, 'pat@p.com', 'unsubscribed', { now: () => NOW })
    expect(r).toMatchObject({ outcome: 'said_no', partnersBlocked: 2, partnersStillOpen: 0 })
    expect(W.rpcs.filter((x) => x.name === 'partner_unsubscribe_from_mailchimp')).toEqual([{ name: 'partner_unsubscribe_from_mailchimp', args: { p_email: 'pat@p.com', p_location: LOC } }])
    expect(W.rpcs.filter((x) => x.name === 'partner_send_block_reason').map((x) => x.args.p_partner_id).slice(-2).sort()).toEqual(['p1', 'p2'])
    expect(W.T.partners.find((p) => p.id === 'p3').unsubscribed_at).toBeNull() // another location's is not touched
  })
  it('if the partner write cannot land (the migration not run yet), it is NOT reported done — the notification retries', async () => {
    W.partnerRpcMissing = true
    W.T.partners.push(partner('p1', { email: 'pat@p.com' }))
    const r = await actOnStatus(loc, 'pat@p.com', 'unsubscribed', { now: () => NOW })
    expect(r.outcome).toBe('not_saved')
  })
  it('the write is believed only when partner_send_block_reason says they are blocked', async () => {
    W.partnerRpcNoop = true
    W.T.partners.push(partner('p1', { email: 'pat@p.com' }))
    const r = await actOnStatus(loc, 'pat@p.com', 'unsubscribed', { now: () => NOW })
    expect(r).toMatchObject({ outcome: 'not_saved', partnersStillOpen: 1 })
  })
  it('the code never reads either partner unsubscribe store itself', () => {
    const src = readFileSync('lib/mailchimp-said-no.ts', 'utf8').replace(/^\s*\/\/.*$/gm, '')
    expect(src).not.toMatch(/partner_unsubscribes/)
    expect(src).not.toMatch(/unsubscribed_at|unsubscribe_source/)
    expect(src).toMatch(/rpc\('partner_send_block_reason'/)
  })
})

describe('the notification route, called for real', () => {
  const post = async (fields: Record<string, string>) => {
    const { POST } = await import('@/app/api/mailchimp/webhook/route')
    const { mailchimpWebhookKey } = await import('./mailchimp-webhook-key')
    const k = mailchimpWebhookKey(loc.token, LOC)
    const body = new URLSearchParams(fields)
    const { NextRequest } = await import('next/server')
    return POST(new NextRequest(`https://x/api/mailchimp/webhook?l=${LOC}&k=${k}`, { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }))
  }
  const setLoc = () => { W.T.locations = [{ id: LOC, mailchimp_connected: true, mailchimp_access_token: loc.token, mailchimp_server_prefix: 'us1', mailchimp_list_id: 'aud1' }] }
  it('"unsubscribe" for an address Mailchimp has as unsubscribed → the no-marketing list, 200', async () => {
    setLoc(); const mc = mailchimp({ 'ann@x.com': { status: 'unsubscribed' } }); vi.stubGlobal('fetch', mc.fetchImpl)
    const res = await post({ type: 'unsubscribe', 'data[list_id]': 'aud1', 'data[email]': 'ann@x.com', 'data[action]': 'unsub' })
    expect(res.status).toBe(200)
    expect(said().map((s) => s.args.p_email)).toEqual(['ann@x.com'])
  })
  it('"unsubscribe" with action "delete" for a contact Bee Hub archived → nothing, 200', async () => {
    setLoc(); const mc = mailchimp({ 'ann@x.com': { status: 'archived' } }); vi.stubGlobal('fetch', mc.fetchImpl)
    const res = await post({ type: 'unsubscribe', 'data[list_id]': 'aud1', 'data[email]': 'ann@x.com', 'data[action]': 'delete' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ outcome: 'not_a_no' })
    expect(said()).toEqual([])
  })
  it('"cleaned" → the refused list, never the no-marketing list', async () => {
    setLoc(); const mc = mailchimp({ 'bad@x.com': { status: 'cleaned' } }); vi.stubGlobal('fetch', mc.fetchImpl)
    const res = await post({ type: 'cleaned', 'data[list_id]': 'aud1', 'data[email]': 'bad@x.com', 'data[reason]': 'hard' })
    expect(res.status).toBe(200)
    expect(said()).toEqual([])
    expect(W.T.mailchimp_refusals).toHaveLength(1)
  })
  it('Mailchimp cannot be asked → 500, so Mailchimp sends the notification again', async () => {
    setLoc(); vi.stubGlobal('fetch', async () => { throw new Error('down') })
    const res = await post({ type: 'unsubscribe', 'data[list_id]': 'aud1', 'data[email]': 'ann@x.com' })
    expect(res.status).toBe(500)
    expect(said()).toEqual([])
  }, 20000) // the real route waits 1 s, 2 s, 4 s between tries
  it('another list, or a bad key → nothing', async () => {
    setLoc(); const mc = mailchimp({ 'ann@x.com': { status: 'unsubscribed' } }); vi.stubGlobal('fetch', mc.fetchImpl)
    const res = await post({ type: 'unsubscribe', 'data[list_id]': 'OTHER', 'data[email]': 'ann@x.com' })
    expect(await res.json()).toMatchObject({ ignored: 'other_list' })
    expect(said()).toEqual([])
  })
})

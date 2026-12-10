// lib/mailchimp-notification.test.ts — a first-time connection creates a
// notification that includes unsubscribe and cleaned (Kevin, 2026-12-10).
import { describe, it, expect, vi } from 'vitest'
vi.mock('./supabase-service', () => ({ supabaseService: {} }))
import { runLiveSync } from './mailchimp-live'
import { readFileSync } from 'node:fs'
import { ensureNotification, NOTIFY_ORIGIN } from './mailchimp-notification'
import { mailchimpWebhookUrl } from './mailchimp-webhook-key'

const LOC = '80ffb75d-44a9-4160-aee1-9919dd97de97'
const loc = { id: LOC, listId: 'aud9', token: 'tok-new-connection-0001', prefix: 'us5' }
const BASE = 'https://us5.api.mailchimp.com/3.0/lists/aud9/webhooks'
const ourUrl = () => mailchimpWebhookUrl(NOTIFY_ORIGIN, loc.token, LOC)!

function mailchimp(hooks: any[], opts: { unreadable?: boolean; refuse?: boolean } = {}) {
  const calls: Array<{ method: string; url: string; body?: any }> = []
  const fetchImpl = async (url: string, init: any) => {
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ method: init.method, url, body })
    const ok = (b: any, status = 200) => ({ status, text: async () => JSON.stringify(b) })
    if (init.method === 'GET') return opts.unreadable ? ok({}, 503) : ok({ webhooks: hooks })
    if (opts.refuse) return ok({ detail: 'no' }, 400)
    if (init.method === 'POST') { hooks.push({ id: 'new1', ...body }); return ok({ id: 'new1', ...body }) }
    if (init.method === 'PATCH') { const id = url.split('/').pop(); const h = hooks.find((x) => x.id === id); Object.assign(h, body); return ok(h) }
    return ok({}, 405)
  }
  return { calls, fetchImpl, writes: () => calls.filter((c) => c.method !== 'GET') }
}

describe('a first-time connection creates a notification that includes unsubscribe and cleaned', () => {
  it('no notification on the audience → one is created: subscribe, unsubscribe and cleaned, from every source, at this connection\'s address', async () => {
    const mc = mailchimp([])
    expect(await ensureNotification(loc, { fetchImpl: mc.fetchImpl })).toEqual({ ok: true, did: 'created' })
    expect(mc.writes()).toEqual([{ method: 'POST', url: BASE, body: {
      url: ourUrl(),
      events: { subscribe: true, unsubscribe: true, cleaned: true, profile: false, upemail: false, campaign: false },
      sources: { user: true, admin: true, api: true },
    } }])
    expect(ourUrl()).toMatch(new RegExp(`^${NOTIFY_ORIGIN}/api/mailchimp/webhook\\?l=${LOC}&k=[0-9a-f]+$`))
  })
  it('a subscribe-only notification (like Test Location\'s 4c44c99a46) → unsubscribe and cleaned are added; nothing else about it changes', async () => {
    const hooks = [{ id: 'h1', url: ourUrl(), events: { subscribe: true, unsubscribe: false, cleaned: false, profile: true, upemail: false, campaign: false }, sources: { user: true, admin: false, api: true } }]
    const mc = mailchimp(hooks)
    expect(await ensureNotification(loc, { fetchImpl: mc.fetchImpl })).toEqual({ ok: true, did: 'updated' })
    expect(mc.writes()).toEqual([{ method: 'PATCH', url: `${BASE}/h1`, body: { url: ourUrl(), events: { subscribe: true, unsubscribe: true, cleaned: true, profile: true, upemail: false, campaign: false } } }])
    expect(hooks[0].sources).toEqual({ user: true, admin: false, api: true })
  })
  it('a reconnect (a new token, so a new key): the address is put right', async () => {
    const old = mailchimpWebhookUrl(NOTIFY_ORIGIN, 'tok-old-connection', LOC)!
    const hooks = [{ id: 'h1', url: old, events: { subscribe: true, unsubscribe: true, cleaned: true } }]
    const mc = mailchimp(hooks)
    expect(await ensureNotification(loc, { fetchImpl: mc.fetchImpl })).toEqual({ ok: true, did: 'updated' })
    expect(hooks[0].url).toBe(ourUrl())
  })
  it('already right → nothing is written', async () => {
    const mc = mailchimp([{ id: 'h1', url: ourUrl(), events: { subscribe: true, unsubscribe: true, cleaned: true } }])
    expect(await ensureNotification(loc, { fetchImpl: mc.fetchImpl })).toEqual({ ok: true, did: 'already' })
    expect(mc.writes()).toEqual([])
  })
  it('the owner\'s own notifications, and Bee Hub\'s for another location, are never touched', async () => {
    const other = mailchimpWebhookUrl(NOTIFY_ORIGIN, loc.token, 'ca048441-2f72-4f61-9430-e6e7f5fb2b23')!
    const hooks = [{ id: 'zap', url: 'https://hooks.zapier.com/x', events: { subscribe: true } }, { id: 'nwa', url: other, events: { subscribe: true } }]
    const mc = mailchimp(hooks)
    expect((await ensureNotification(loc, { fetchImpl: mc.fetchImpl })).ok).toBe(true)
    expect(mc.writes().map((w) => w.method + ' ' + w.url)).toEqual([`POST ${BASE}`])
  })
  it('a dry run writes nothing; Mailchimp unreadable writes nothing; a refusal is reported, not hidden', async () => {
    const dry = mailchimp([])
    expect(await ensureNotification(loc, { fetchImpl: dry.fetchImpl, dryRun: true })).toEqual({ ok: true, did: 'would_create' })
    expect(dry.writes()).toEqual([])
    const down = mailchimp([], { unreadable: true })
    expect((await ensureNotification(loc, { fetchImpl: down.fetchImpl })).ok).toBe(false)
    expect(down.writes()).toEqual([])
    expect(await ensureNotification(loc, { fetchImpl: mailchimp([], { refuse: true }).fetchImpl })).toMatchObject({ ok: false, reason: 'refused' })
  })
})

describe('it runs when the owner chooses their audience, and every 15 minutes', () => {
  it('choosing the audience makes the notification for THAT audience, after the choice is saved', () => {
    const src = readFileSync('app/api/mailchimp/audiences/route.ts', 'utf8')
    const save = src.indexOf('await saveAudience(')
    const make = src.indexOf('await ensureNotification({ id: g.locationUuid, listId: chosen.id, token: g.token, prefix: g.dc })')
    expect(save).toBeGreaterThan(0)
    expect(make).toBeGreaterThan(save)
  })
  it('the 15-minute run, for real: a connected location with no notification gets one', async () => {
    const T: Record<string, any[]> = { locations: [{ id: LOC, mailchimp_connected: true, mailchimp_access_token: loc.token, mailchimp_server_prefix: 'us5', mailchimp_list_id: 'aud9', mailchimp_sync_live: false, mailchimp_first_sync_at: null }], mailchimp_changes: [] }
    const q = (t: string) => { const f: any[] = []; const o: any = { select: () => o, eq: (c: string, v: any) => { f.push((r: any) => r[c] === v); return o }, lte: () => o, order: () => o, limit: () => o, maybeSingle: () => Promise.resolve({ data: (T[t] || []).find((r) => f.every((g) => g(r))) ?? null, error: null }), then: (ok: any) => Promise.resolve({ data: (T[t] || []).filter((r) => f.every((g) => g(r))), error: null }).then(ok) }; return o }
    const mc = mailchimp([])
    const fetchImpl = async (url: string, init: any) => url.includes('/webhooks') ? mc.fetchImpl(url, init) : { status: 200, text: async () => JSON.stringify({ members: [], total_items: 0 }) }
    const r = await runLiveSync({ db: { from: q, rpc: async () => ({ data: null, error: null }) }, fetchImpl: fetchImpl as any, sleep: async () => {}, saidNoLocations: [LOC], open: () => true, historyStateImpl: async () => 'done' })
    expect(r.notifications![LOC]).toEqual({ ok: true, did: 'created' })
    expect(mc.writes()[0].body.events).toMatchObject({ subscribe: true, unsubscribe: true, cleaned: true })
  })
  it('every run makes sure of it, before the unsubscribe catch-up, at every open connected location', () => {
    const src = readFileSync('lib/mailchimp-live.ts', 'utf8')
    const make = src.indexOf('report.notifications![id] = await ensureNotification(loc,')
    expect(make).toBeGreaterThan(0)
    expect(make).toBeLessThan(src.indexOf('report.saidNo![id] = await catchUpSaidNo(loc,'))
  })
})

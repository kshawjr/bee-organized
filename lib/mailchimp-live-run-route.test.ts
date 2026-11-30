// The on-demand live sync (app/api/mailchimp/live-run): Kevin only, Test
// Location only, a dry run unless he asks for the real one.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const s = vi.hoisted(() => ({ user: null as any, role: 'super_admin', target: { ok: true, locationUuid: 'a8fe17f6-fd16-4ed3-8730-550a65d69ad6' } as any, runs: [] as any[] }))
vi.mock('@/lib/supabase-server', () => ({
  createServerSupabaseClient: async () => ({
    auth: { getUser: async () => ({ data: { user: s.user } }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: s.user ? { id: s.user.id, role: s.role } : null }) }) }) }),
  }),
}))
vi.mock('@/lib/mailchimp-oauth-guard', () => ({ resolveMailchimpTarget: async () => s.target }))
vi.mock('@/lib/mailchimp-live', () => ({ runLiveSync: async (o: any) => { s.runs.push(o); return { due: 0, added: 0, updated: 0, archived: 0, held: 0, stopped: null, dryRun: o.dryRun } } }))

import { GET, POST } from '@/app/api/mailchimp/live-run/route'
import { LIVE_RUN_USER, LIVE_RUN_LOCATION } from '@/lib/mailchimp-live-run'

const post = (body: any) => POST(new Request('http://x/api/mailchimp/live-run', { method: 'POST', body: JSON.stringify(body) }) as any)
const get = () => GET(new Request('http://x/api/mailchimp/live-run') as any)

beforeEach(() => { s.user = { id: LIVE_RUN_USER }; s.role = 'super_admin'; s.target = { ok: true, locationUuid: LIVE_RUN_LOCATION }; s.runs.length = 0 })

describe('who may run it', () => {
  it('nobody signed in, another super admin, or Kevin\'s id without super admin: "not found", and nothing runs', async () => {
    for (const setup of [() => { s.user = null }, () => { s.user = { id: '00000000-0000-0000-0000-000000000001' } }, () => { s.role = 'owner' }]) {
      beforeEachReset(); setup()
      for (const res of [await get(), await post({ real: true })]) expect(res.status).toBe(404)
    }
    expect(s.runs).toEqual([])
  })
  it('the roll-out lock refuses → "not found", nothing runs', async () => {
    s.target = { ok: false, reason: 'coming_soon' }
    expect((await post({ real: true })).status).toBe(404)
    expect(s.runs).toEqual([])
  })
})

describe('what it runs', () => {
  it('GET is a dry run, for Test Location only', async () => {
    const r = await get()
    expect(r.status).toBe(200)
    expect(s.runs).toEqual([{ dryRun: true, onlyLocation: 'a8fe17f6-fd16-4ed3-8730-550a65d69ad6' }])
  })
  it('POST is a dry run unless it says { "real": true } exactly', async () => {
    for (const body of [{}, { real: 'true' }, { real: 1 }, null]) await post(body)
    expect(s.runs.every((o) => o.dryRun === true)).toBe(true)
    await post({ real: true })
    expect(s.runs.at(-1)).toEqual({ dryRun: false, onlyLocation: LIVE_RUN_LOCATION })
  })
})

function beforeEachReset() { s.user = { id: LIVE_RUN_USER }; s.role = 'super_admin'; s.target = { ok: true, locationUuid: LIVE_RUN_LOCATION } }

// The audience route makes the list's notification to Bee Hub after the
// choice is saved (lib/mailchimp-notification.ts; Kevin, 2026-12-10).
import { describe, it, expect, vi, beforeEach } from 'vitest'
const LOC = '80ffb75d-44a9-4160-aee1-9919dd97de97'
describe('the audience route, called for real', () => {
  const h = vi.hoisted(() => ({ ensured: [] as any[], saved: [] as any[] }))
  vi.mock('@/lib/supabase-server', () => ({ createServerSupabaseClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'owner-1' } } }) } }) }))
  vi.mock('@/lib/mailchimp-oauth-guard', () => ({ resolveMailchimpTarget: async () => ({ ok: true, locationUuid: '80ffb75d-44a9-4160-aee1-9919dd97de97' }), targetFailureResponse: () => ({ status: 403, error: 'x' }) }))
  vi.mock('@/lib/supabase-service', () => ({ supabaseService: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: '80ffb75d-44a9-4160-aee1-9919dd97de97', mailchimp_access_token: 'tok', mailchimp_server_prefix: 'us5', mailchimp_connected: true }, error: null }) }) }) }) } }))
  vi.mock('@/lib/mailchimp', async (orig) => ({ ...(await orig() as any), listAudiences: async () => ({ ok: true, audiences: [{ id: 'aud9', name: 'Portland Friends' }] }) }))
  vi.mock('@/lib/mailchimp-connection-write', () => ({ saveAudience: async (id: string, a: any) => { h.saved.push([id, a]); return { ok: true, changed: true, progressReset: false, previousName: null } } }))
  vi.mock('@/lib/mailchimp-notification', async (orig) => ({ ...(await orig() as any), ensureNotification: async (l: any) => { h.ensured.push(l); return { ok: true, did: 'created' } } }))
  beforeEach(() => { h.ensured.length = 0; h.saved.length = 0 })
  it('POST an audience → saved, then its notification is made, and the answer says so', async () => {
    const { POST } = await import('@/app/api/mailchimp/audiences/route')
    const res = await POST(new Request('http://x/api/mailchimp/audiences', { method: 'POST', body: JSON.stringify({ location_id: LOC, list_id: 'aud9' }) }) as any)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ notification: 'created', list_id: 'aud9' })
    expect(h.saved).toEqual([[LOC, { id: 'aud9', name: 'Portland Friends' }]])
    expect(h.ensured).toEqual([{ id: LOC, listId: 'aud9', token: 'tok', prefix: 'us5' }])
  })
})

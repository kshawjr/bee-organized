// Mailchimp "Coming soon" is enforced on the SERVER, not only on screen
// (Kevin, 2026-11-29).
//
// Until roll-out, the Connections card is greyed everywhere but Test Location.
// Before this, the routes behind it did not ask, so an owner at Chattanooga,
// Orlando or Southwest Austin who typed an address could still start a
// connection or choose a list. These tests call the real route handlers
// directly, as an owner at a "Coming soon" location, and prove each is refused
// before anything is read from or written to Mailchimp or the database. The
// same calls as the Test Location owner get through, so the test is really
// looking. Disconnect stays open on purpose.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'

const TEST_LOC = 'a8fe17f6-fd16-4ed3-8730-550a65d69ad6' // Test Location — open
const CHATT = 'e7b05e53-7bd7-48de-a13b-10018c8b1b08'    // Chattanooga — Coming soon
// Central Denver (tarag@) — NOT in roll-out 1 (Kevin, 2026-12-10; Northwest Arkansas is tara@).
const CENTRAL_DENVER = '1afcb77f-1465-4844-be96-76354825f51d'

let caller: any = null
const touched: string[] = [] // every downstream call that would act

vi.mock('@/lib/supabase-server', () => ({
  createServerSupabaseClient: async () => ({
    auth: { getUser: async () => ({ data: { user: caller ? { id: caller.id } : null } }) },
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: caller, error: null }) }) }) }),
  }),
}))

// Location reads: only the guard's "does this location exist" read is
// answered. Anything else that reaches the database is recorded.
vi.mock('@/lib/supabase-service', () => {
  const chain: any = (table: string) => {
    const c: any = {
      select: () => c,
      eq: (field: string, value: string) => {
        c._f = field; c._v = value; return c
      },
      maybeSingle: async () => {
        if (table === 'locations' && c._f === 'id' && (c._v === TEST_LOC || c._v === CHATT || c._v === CENTRAL_DENVER)) {
          return { data: { id: c._v, location_id: c._v === TEST_LOC ? 'loc_test' : 'loc_chatt', name: 'x', mailchimp_access_token: 'tok', mailchimp_server_prefix: 'us1', mailchimp_connected: true }, error: null }
        }
        touched.push(`db:${table}`); return { data: null, error: null }
      },
      single: async () => { touched.push(`db:${table}`); return { data: null, error: null } },
      update: () => { touched.push(`db-write:${table}`); return c },
    }
    return c
  }
  return { supabaseService: { from: (t: string) => chain(t) } }
})

vi.mock('@/lib/mailchimp', () => ({
  getAuthUrl: (state: string) => { touched.push('mailchimp:auth-url'); return 'https://login.mailchimp.com/oauth2/authorize?state=' + state },
  listAudiences: async () => { touched.push('mailchimp:list-audiences'); return { ok: true, audiences: [{ id: 'abc123', name: 'List' }] } },
  exchangeCode: async () => { touched.push('mailchimp:exchange'); return { ok: false } },
  getMetadata: async () => { touched.push('mailchimp:metadata'); return { ok: false } },
}))
vi.mock('@/lib/mailchimp-connection-write', () => ({
  saveAudience: async () => { touched.push('write:audience'); return { ok: true } },
  saveConnection: async () => { touched.push('write:connection'); return { ok: true } },
  clearConnection: async () => { touched.push('write:clear'); return { ok: true } },
}))
// 2026-12-10: choosing an audience also starts the full read of old
// unsubscribes (lib/mailchimp-said-no.ts) — recorded here like every other touch.
vi.mock('@/lib/mailchimp-said-no', () => ({
  readSaidNoHistory: async () => { touched.push('read:said-no-history'); return { complete: true } },
  HISTORY_ROUTE_BUDGET_MS: 40_000,
}))
vi.mock('@/lib/mailchimp-review-load', () => ({ loadReview: async () => { touched.push('read:review'); return { ok: true } } }))
vi.mock('@/lib/mailchimp-review-choices', () => ({ saveChoice: async () => { touched.push('write:tick'); return { ok: true } } }))

const owner = (loc: string) => ({ id: 'u-owner', role: 'owner', location_id: loc })
const superAdmin = { id: 'u-super', role: 'super_admin', location_id: TEST_LOC }

const req = (url: string, body?: any) => new Request('https://beehive.example' + url, body === undefined
  ? { method: 'GET' }
  : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) as any

beforeEach(() => {
  touched.length = 0
  process.env.MAILCHIMP_CLIENT_ID = 'id'
  process.env.MAILCHIMP_CLIENT_SECRET = 'secret'
})

const routes = {
  connect: () => import('../app/api/mailchimp/connect/route'),
  audiences: () => import('../app/api/mailchimp/audiences/route'),
  review: () => import('../app/api/mailchimp/review/route'),
  overview: () => import('../app/api/mailchimp/overview/route'),
}

describe('Central Denver is not in roll-out 1 (tarag@, not tara@ at Northwest Arkansas)', () => {
  it('its owner cannot start a connection or choose a list', async () => {
    caller = owner(CENTRAL_DENVER)
    const c = await (await routes.connect()).GET(req('/api/mailchimp/connect'))
    expect(c.status).toBe(403)
    expect(await c.json()).toEqual({ error: 'mailchimp_coming_soon' })
    const a = await (await routes.audiences()).POST(req('/api/mailchimp/audiences', { list_id: 'abc123' }))
    expect(a.status).toBe(403)
    expect(touched).toEqual([])
  })
})

describe('an owner at a "Coming soon" location, calling the route directly', () => {
  it('cannot START A CONNECTION: refused, no Mailchimp sign-in link, no state cookie', async () => {
    caller = owner(CHATT)
    const { GET } = await routes.connect()
    const res = await GET(req('/api/mailchimp/connect'))
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'mailchimp_coming_soon' })
    expect(res.headers.get('location')).toBeNull()
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(touched).toEqual([])
  })

  it('cannot CHOOSE A LIST: refused, Mailchimp never asked, nothing written', async () => {
    caller = owner(CHATT)
    const { POST } = await routes.audiences()
    const res = await POST(req('/api/mailchimp/audiences', { list_id: 'abc123' }))
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'mailchimp_coming_soon' })
    expect(touched).toEqual([])
  })

  it('cannot even list the audiences to choose from', async () => {
    caller = owner(CHATT)
    const { GET } = await routes.audiences()
    const res = await GET(req('/api/mailchimp/audiences'))
    expect(res.status).toBe(403)
    expect(touched).toEqual([])
  })

  it('cannot read or save the set-up ticks', async () => {
    caller = owner(CHATT)
    const { GET, POST } = await routes.review()
    expect((await GET(req('/api/mailchimp/review'))).status).toBe(403)
    expect((await POST(req('/api/mailchimp/review', { scope: 'tag', key: 'x', choice: 'out' }))).status).toBe(403)
    expect(touched).toEqual([])
  })

  it('cannot read the overview', async () => {
    caller = owner(CHATT)
    expect((await (await routes.overview()).GET(req('/api/mailchimp/overview'))).status).toBe(403)
    expect(touched).toEqual([])
  })

  it('naming Test Location in the address does not help: an owner gets their own location only', async () => {
    caller = owner(CHATT)
    const res = await (await routes.audiences()).POST(req('/api/mailchimp/audiences', { location_id: TEST_LOC, list_id: 'abc123' }))
    expect(res.status).toBe(403)
    expect(touched).toEqual([])
  })

  it('a super admin naming a "Coming soon" location is refused too: the card is greyed for everyone', async () => {
    caller = superAdmin
    const res = await (await routes.connect()).GET(req('/api/mailchimp/connect?location_id=' + CHATT))
    expect(res.status).toBe(403)
    expect(touched).toEqual([])
  })
})

describe('the same calls at Test Location still work (so the refusals above are real)', () => {
  it('the Test Location owner is sent to Mailchimp to connect, with the signed cookie', async () => {
    caller = owner(TEST_LOC)
    const res = await (await routes.connect()).GET(req('/api/mailchimp/connect'))
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toMatch(/^https:\/\/login\.mailchimp\.com\//)
    expect(res.headers.get('set-cookie')).toMatch(/bh_mailchimp_oauth=/)
    expect(touched).toEqual(['mailchimp:auth-url'])
  })

  it('the Test Location owner can choose a list', async () => {
    caller = owner(TEST_LOC)
    const res = await (await routes.audiences()).POST(req('/api/mailchimp/audiences', { list_id: 'abc123' }))
    expect(res.status).toBe(200)
    // 2026-12-10: then the full read of old unsubscribes, before any first sync.
    expect(touched).toEqual(['mailchimp:list-audiences', 'write:audience', 'read:said-no-history'])
  })

  it('the Test Location owner can read the ticks', async () => {
    caller = owner(TEST_LOC)
    expect((await (await routes.review()).GET(req('/api/mailchimp/review'))).status).not.toBe(403)
  })
})

describe('the check lives in the one lock, so no Mailchimp route can miss it', () => {
  const ROOT = join(__dirname, '..')
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => {
    const p = join(d, f)
    return statSync(p).isDirectory() ? walk(p) : (f === 'route.ts' ? [p] : [])
  })
  const files = walk(join(ROOT, 'app/api')).filter((f) => readFileSync(f, 'utf8').includes('resolveMailchimpTarget('))

  it('the scan is really looking: it finds the Mailchimp routes', () => {
    expect(files.length).toBeGreaterThanOrEqual(11)
  })

  it('only Disconnect is let through while "Coming soon"', () => {
    const exempt = files.filter((f) => readFileSync(f, 'utf8').includes('evenComingSoon: true')).map((f) => f.slice(ROOT.length + 1)).sort()
    expect(exempt).toEqual(['app/api/locations/[id]/mailchimp-disconnect/route.ts'])
  })

  it('the lock refuses a closed location unless told otherwise', async () => {
    const { resolveMailchimpTarget, targetFailureResponse } = await import('./mailchimp-oauth-guard')
    const supa: any = { from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: owner(CHATT), error: null }) }) }) }) }
    expect(await resolveMailchimpTarget(supa, 'u', null)).toEqual({ ok: false, reason: 'coming_soon' })
    expect(await resolveMailchimpTarget(supa, 'u', null, { evenComingSoon: true })).toMatchObject({ ok: true, locationUuid: CHATT })
    expect(targetFailureResponse('coming_soon')).toEqual({ status: 403, error: 'mailchimp_coming_soon' })
  })
})

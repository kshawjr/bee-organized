// NETWORK & NURTURE UNLOCK (Kevin, 2026-12-11). What this pins:
//   1. A location with network_unlocked_at set unlocks Network for every role there
//   2. network_unlocked_at is never cleared, by disconnect, reconnect or audience switch
//   3. Corporate and super admins see Network everywhere, unconditionally
//   4. A location without the date stays greyed for owners, managers and read-only
//   5. The menu and the server give the same answer, from one file
//   6. No owner reaches another location's Network data
//   7. No screen tells an owner this is a super-admin preview
// Plus: view-as asks about the viewed person's location, and a seat with no
// location gets the grey (never an "All locations" Network the server refuses).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const h = vi.hoisted(() => {
  const state: any = { sessionUser: null, hubUser: null, tables: {} as Record<string, any[]>, calls: [] as any[], badCols: [] as string[] }
  const makeBuilder = (table: string, client: 'session' | 'service') => {
    const ctx: any = { table, client, op: 'select', cols: '', filters: [] as any[], payload: null }
    const b: any = {}
    b.select = (cols?: any) => { if (ctx.op === 'select') ctx.cols = cols || ''; return b }
    for (const op of ['insert', 'update', 'upsert', 'delete']) b[op] = (payload?: any) => { ctx.op = op; ctx.payload = payload; return b }
    b.eq = (col: string, val: any) => { ctx.filters.push(['eq', col, val]); return b }
    b.is = (col: string, val: any) => { ctx.filters.push(['is', col, val]); return b }
    b.in = (col: string, vals: any[]) => { ctx.filters.push(['in', col, vals]); return b }
    b.not = (col: string, op: string, val: any) => { ctx.filters.push(['not', col, op, val]); return b }
    b.or = () => b
    b.neq = () => b
    b.order = () => b
    b.range = () => b
    const resolve = () => {
      state.calls.push(ctx)
      if (client === 'session' && table === 'hub_users') return Promise.resolve({ data: state.hubUser, error: null })
      if (state.badCols.some((c: string) => String(ctx.cols).includes(c) || (ctx.payload && c in ctx.payload))) {
        return Promise.resolve({ data: null, error: { message: 'column does not exist' } })
      }
      let rows = (state.tables[table] || []).slice()
      for (const fl of ctx.filters) {
        if (fl[0] === 'eq') rows = rows.filter((r: any) => r[fl[1]] === fl[2])
        if (fl[0] === 'is' && fl[2] === null) rows = rows.filter((r: any) => r[fl[1]] == null)
        if (fl[0] === 'in') rows = rows.filter((r: any) => fl[2].includes(r[fl[1]]))
      }
      if (ctx.op === 'update') { for (const r of rows) Object.assign(r, ctx.payload); return Promise.resolve({ data: rows.map((r: any) => ({ id: r.id })), error: null }) }
      return Promise.resolve({ data: rows, error: null })
    }
    b.single = () => resolve().then((r: any) => ({ ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data }))
    b.maybeSingle = b.single
    b.then = (res: any, rej: any) => resolve().then(res, rej)
    return b
  }
  const db = { from: (t: string) => makeBuilder(t, 'service') }
  return { state, makeBuilder, db }
})

vi.mock('@/lib/supabase-service', () => ({ supabaseService: h.db }))
vi.mock('@/lib/supabase-server', () => ({
  createServerSupabaseClient: async () => ({
    auth: { getUser: async () => ({ data: { user: h.state.sessionUser } }) },
    from: (t: string) => h.makeBuilder(t, 'session'),
  }),
}))

import { maySeeNewNetwork, callerMaySeeNewNetwork, locationHasUnlockedNetwork, loadNetworkUnlockById, NETWORK_EVERYWHERE_ROLES } from './access'
import { stampNetworkUnlocked } from '../mailchimp-sync'
import { saveAudience, saveConnection, clearConnection } from '../mailchimp-connection-write'
import * as listRoute from '@/app/api/network/list/route'
import * as countsRoute from '@/app/api/network/counts/route'

const ROOT = join(__dirname, '..', '..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')
const LOC_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const LOC_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const OPEN = { network_unlocked_at: '2026-12-11T10:43:49Z', mailchimp_first_sync_at: null }
const SHUT = { network_unlocked_at: null, mailchimp_first_sync_at: null }
const LOCAL_ROLES = ['owner', 'manager', 'lite_user', 'franchise'] // server spellings + the client's franchise

beforeEach(() => {
  h.state.calls = []
  h.state.badCols = []
  h.state.tables = {
    locations: [
      { id: LOC_A, ...OPEN },
      { id: LOC_B, ...SHUT },
    ],
    partners: [
      { id: 'pa', location_id: LOC_A, name: 'Ann', deleted_at: null, partner_tags: [] },
      { id: 'pb', location_id: LOC_B, name: 'Bo', deleted_at: null, partner_tags: [] },
    ],
    lookups: [], reminders: [],
  }
})

describe('1. an unlocked location opens Network for every role there', () => {
  it.each(LOCAL_ROLES)('%s', (role) => expect(maySeeNewNetwork(role, OPEN)).toBe(true))
  it('the first-sync date alone also opens it (before the migration, or a stamp that did not land)', () => {
    expect(locationHasUnlockedNetwork({ network_unlocked_at: null, mailchimp_first_sync_at: '2026-12-11T10:43:49Z' })).toBe(true)
  })
  it.each(['owner', 'manager', 'lite_user'])('the server says yes to a %s at an unlocked location', async (role) => {
    expect(await callerMaySeeNewNetwork({ role, locationId: LOC_A }, h.db)).toBe(true)
  })
  it('before the migration (no such column) the server falls back to the first-sync date', async () => {
    h.state.badCols = ['network_unlocked_at']
    h.state.tables.locations[0] = { id: LOC_A, mailchimp_first_sync_at: '2026-12-11T10:43:49Z' }
    expect(await callerMaySeeNewNetwork({ role: 'owner', locationId: LOC_A }, h.db)).toBe(true)
  })
})

describe('2. network_unlocked_at is never cleared', () => {
  const unlockWrites = () => h.state.calls.filter((c: any) => c.op === 'update' && c.payload && 'network_unlocked_at' in c.payload)
  it('disconnect, reconnect and an audience switch write every Mailchimp date but not this one', async () => {
    h.state.tables.locations[0] = { id: LOC_A, network_unlocked_at: '2026-12-11T10:43:49Z', mailchimp_first_sync_at: '2026-12-11T10:43:49Z', mailchimp_list_id: 'old' }
    expect((await saveAudience(LOC_A, { id: 'new1', name: 'New' }, { db: h.db })).ok).toBe(true)
    expect((await saveConnection(LOC_A, { accessToken: 't', serverPrefix: 'us1', accountName: 'x' }, { db: h.db })).ok).toBe(true)
    expect((await clearConnection(LOC_A, { db: h.db })).ok).toBe(true)
    expect(h.state.tables.locations[0].mailchimp_first_sync_at).toBeNull() // the first-sync date WAS wiped
    expect(h.state.tables.locations[0].network_unlocked_at).toBe('2026-12-11T10:43:49Z') // this one was not
    expect(unlockWrites()).toEqual([])
    expect(await callerMaySeeNewNetwork({ role: 'owner', locationId: LOC_A }, h.db)).toBe(true) // still open
  })
  it('no file in the app ever writes it except the one stamp', () => {
    const hits: string[] = []
    const walk = (dir: string) => {
      for (const n of readdirSync(join(ROOT, dir))) {
        if (n === 'node_modules' || n.startsWith('.')) continue
        const p = join(dir, n)
        if (statSync(join(ROOT, p)).isDirectory()) walk(p)
        else if (/\.(ts|tsx|js|jsx|mjs)$/.test(n) && !/\.test\./.test(n) && !/-footprint\.ts$/.test(n)) { // a footprint quotes code as text
          const src = read(p)
          if (/update\(\{[^}]*network_unlocked_at/.test(src) || /network_unlocked_at\s*:\s*null\b/.test(src)) hits.push(p)
        }
      }
    }
    for (const d of ['app', 'lib', 'components', 'scripts']) walk(d)
    expect(hits).toEqual(['lib/mailchimp-sync.ts'])
    expect(read('lib/mailchimp-sync.ts').match(/network_unlocked_at\s*:/g)).toHaveLength(1) // the one stamp
    expect(read('lib/mailchimp-sync.ts')).not.toMatch(/network_unlocked_at\s*:\s*null/)
  })
  it('the stamp sets it once, only where empty, and a missing column never throws', async () => {
    h.state.tables.locations[1] = { id: LOC_B, network_unlocked_at: null }
    expect(await stampNetworkUnlocked(h.db, LOC_B, '2026-12-12T00:00:00Z')).toBe(true)
    expect(await stampNetworkUnlocked(h.db, LOC_B, '2027-01-01T00:00:00Z')).toBe(true)
    expect(h.state.tables.locations[1].network_unlocked_at).toBe('2026-12-12T00:00:00Z')
    h.state.badCols = ['network_unlocked_at']
    expect(await stampNetworkUnlocked(h.db, LOC_B, '2027-01-01T00:00:00Z')).toBe(false)
  })
  it('both first-sync stamps are followed by the Network stamp with the same moment', () => {
    const src = read('lib/mailchimp-sync.ts')
    expect(src.match(/update\(\{ mailchimp_first_sync_at: at \}\)/g)).toHaveLength(2)
    expect(src.match(/await stampNetworkUnlocked\(db, locationUuid, at\)/g)).toHaveLength(2)
  })
  it('the migration fills it once from the first-sync date and the undo only drops it', () => {
    const up = read('migrations/network_unlocked_at.sql')
    expect(up).toMatch(/ADD COLUMN network_unlocked_at timestamptz;/)
    expect(up).toMatch(/SET network_unlocked_at = mailchimp_first_sync_at\s+WHERE mailchimp_first_sync_at IS NOT NULL\s+AND network_unlocked_at IS NULL;/)
    expect(read('migrations/network_unlocked_at_undo.sql')).toMatch(/DROP COLUMN IF EXISTS network_unlocked_at;/)
  })
})

describe('3. corporate and super admins: everywhere, unconditionally', () => {
  it.each(['super_admin', 'admin', 'corporate'])('%s with no location, a locked one, or none known', async (role) => {
    expect(maySeeNewNetwork(role, null)).toBe(true)
    expect(maySeeNewNetwork(role, SHUT)).toBe(true)
    h.state.calls = []
    expect(await callerMaySeeNewNetwork({ role, locationId: null }, h.db)).toBe(true)
    expect(h.state.calls).toEqual([]) // nothing read: no condition
  })
  it('that is the whole list', () => expect([...NETWORK_EVERYWHERE_ROLES]).toEqual(['super_admin', 'admin', 'corporate']))
})

describe('4. a locked location stays greyed for everyone else', () => {
  it.each(LOCAL_ROLES)('%s', (role) => {
    expect(maySeeNewNetwork(role, SHUT)).toBe(false)
    expect(maySeeNewNetwork(role, null)).toBe(false)
  })
  it.each(['owner', 'manager', 'lite_user'])('the server says no to a %s at a locked location, or with no location', async (role) => {
    expect(await callerMaySeeNewNetwork({ role, locationId: LOC_B }, h.db)).toBe(false)
    expect(await callerMaySeeNewNetwork({ role, locationId: null }, h.db)).toBe(false)
  })
  it('a read that fails reads as locked', async () => {
    h.state.badCols = ['mailchimp_first_sync_at']
    expect(await callerMaySeeNewNetwork({ role: 'owner', locationId: LOC_A }, h.db)).toBe(false)
  })
  it('unknown and empty roles get nothing even at an unlocked location', () => {
    expect(maySeeNewNetwork('', OPEN)).toBe(false)
    expect(maySeeNewNetwork(undefined, OPEN)).toBe(false)
  })
})

describe('5. the menu and the server ask one file, and agree', () => {
  const ROUTES = [
    'app/api/network/list/route.ts', 'app/api/network/counts/route.ts', 'app/api/network/overview/route.ts',
    'app/api/network/import/route.ts', 'app/api/network/contacts/route.ts', 'app/api/network/contacts/bulk/route.ts',
    'app/api/network/contacts/[id]/route.ts', 'app/api/network/contacts/[id]/sequences/route.ts',
    'app/api/network/nurturing/route.ts', 'app/api/network/nurturing/bulk/route.ts', 'app/api/network/nurturing/add/route.ts',
    'app/api/network/nurturing/[id]/route.ts', 'app/api/network/nurturing/[id]/follow-up/route.ts',
  ]
  it.each(ROUTES)('%s asks callerMaySeeNewNetwork with the caller, before anything else', (p) => {
    const src = read(p)
    expect(src).toMatch(/if \(!\(await callerMaySeeNewNetwork\(caller, supabaseService\)\)\)/)
    expect(src).not.toMatch(/maySeeNewNetwork\(caller\.role/)
  })
  it('the menu asks maySeeNewNetwork with the acted-as role and the acted-at location', () => {
    const hub = read('components/BeeHub.jsx')
    expect(hub).toContain('const networkLoc = currentLocation || franchiseLoc || null')
    expect(hub).toContain('const networkOpen = maySeeNewNetwork(role, networkLoc?.networkUnlock)')
    const page = read('app/_hub-page.tsx')
    expect(page).toContain('networkUnlock: currentNetworkUnlock,')
    expect(page).toContain('networkUnlock: networkUnlockById[row.id] || null,')
  })
  it('for every role and location state, the server gives the menu\'s answer', async () => {
    const cases: Array<[string, any]> = []
    for (const role of ['super_admin', 'admin', 'owner', 'manager', 'lite_user', 'nobody']) for (const loc of [LOC_A, LOC_B, null]) cases.push([role, loc])
    for (const [role, loc] of cases) {
      const menuLoc = loc ? (await loadNetworkUnlockById(h.db, [loc]))[loc] : null
      expect([role, loc, await callerMaySeeNewNetwork({ role, locationId: loc }, h.db)]).toEqual([role, loc, maySeeNewNetwork(role, menuLoc)])
    }
  })
  it('view-as: the viewed person\'s location decides, the same rule', () => {
    // franchiseLoc is the viewed user's location; currentLocation is null for a super admin.
    const hub = read('components/BeeHub.jsx')
    expect(hub).toMatch(/const franchiseLoc = !isElevated && viewAsUser\?\.locationId\s*\? \(initialLocations \|\| ALL_LOCATIONS\)\.find\(l=>l\.id===viewAsUser\.locationId\)/)
    expect(maySeeNewNetwork('franchise', { network_unlocked_at: '2026-12-11' })).toBe(true)
    expect(maySeeNewNetwork('franchise', { network_unlocked_at: null })).toBe(false)
  })
})

describe('6. no owner reaches another location\'s Network data', () => {
  const as = (role: string, locationId: string | null) => {
    h.state.sessionUser = { id: 'me' }
    h.state.hubUser = { id: 'me', role, location_id: locationId }
  }
  const get = (mod: any, path: string, qs: string) => mod.GET({ nextUrl: new URL(`http://x/api/network/${path}${qs}`) } as any)
  it('an owner at an unlocked location reads their own list', async () => {
    as('owner', LOC_A)
    const res = await get(listRoute, 'list', `?location_id=${LOC_A}`)
    expect(res.status).toBe(200)
  })
  it.each([['list', listRoute], ['counts', countsRoute]])('%s: another location is "not found"; every location is refused', async (path, mod) => {
    as('owner', LOC_A)
    expect((await get(mod, path, `?location_id=${LOC_B}`)).status).toBe(404)
    expect((await get(mod, path, '')).status).toBe(403)
    expect(h.state.calls.filter((c: any) => c.table === 'partners')).toEqual([])
  })
  it('an owner at a locked location gets 403 before any contact is read', async () => {
    as('owner', LOC_B)
    expect((await get(listRoute, 'list', `?location_id=${LOC_B}`)).status).toBe(403)
    expect(h.state.calls.filter((c: any) => c.table === 'partners')).toEqual([])
  })
})

describe('7. no screen tells an owner this is a super-admin preview', () => {
  it('no preview line, no "tell Kevin", in any Network screen', () => {
    for (const n of readdirSync(join(ROOT, 'components/network'))) {
      const src = read(`components/network/${n}`)
      expect([n, /Only super admins can see this/.test(src)]).toEqual([n, false])
      expect([n, /owners still see Network closed/.test(src)]).toEqual([n, false])
      expect([n, /tell Kevin/i.test(src)]).toEqual([n, false])
      expect([n, /data-preview-note/.test(src)]).toEqual([n, false])
    }
  })
})

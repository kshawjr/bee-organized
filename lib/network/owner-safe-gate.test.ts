// Owner-safe Network routes, part two: THE REAL GATE, ON EVERY ROUTE.
//
// lib/network/owner-safe-routes.test.ts opens the gate in its own file to test
// what owners meet behind it. This file keeps the REAL gate (Kevin,
// 2026-12-11: super admins and corporate everywhere; everyone else once their
// own location has unlocked Network) and pins that at a LOCKED location
// nobody below corporate gets anything from any Network route, and that the
// files outside Network that these routes lean on are byte for byte what
// they were.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { withoutNotFoundFix } from '@/lib/not-found-footprint'

const h = vi.hoisted(() => {
  const state: any = { hubUser: null, calls: [] as any[] }
  const builder = (table: string, client: string): any => {
    const b: any = new Proxy({}, {
      get(_t, k: string) {
        if (k === 'then') return (res: any) => { state.calls.push({ table, client }); return Promise.resolve({ data: client === 'session' && table === 'hub_users' ? state.hubUser : [], error: null }).then(res) }
        if (k === 'single' || k === 'maybeSingle') return () => { state.calls.push({ table, client }); return Promise.resolve({ data: client === 'session' && table === 'hub_users' ? state.hubUser : null, error: null }) }
        return () => b
      },
    })
    return b
  }
  return { state, builder }
})
vi.mock('@/lib/supabase-service', () => ({ supabaseService: { from: (t: string) => h.builder(t, 'service') } }))
vi.mock('@/lib/supabase-server', () => ({
  createServerSupabaseClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'me' } } }) }, from: (t: string) => h.builder(t, 'session') }),
}))

import { NETWORK_EVERYWHERE_ROLES } from './access'
import * as list from '@/app/api/network/list/route'
import * as nurturing from '@/app/api/network/nurturing/route'
import * as counts from '@/app/api/network/counts/route'
import * as person from '@/app/api/network/nurturing/[id]/route'
import * as followUp from '@/app/api/network/nurturing/[id]/follow-up/route'
import * as nurtureBulk from '@/app/api/network/nurturing/bulk/route'
import * as nurtureAdd from '@/app/api/network/nurturing/add/route'
import * as overview from '@/app/api/network/overview/route'
import * as add from '@/app/api/network/contacts/route'
import * as contact from '@/app/api/network/contacts/[id]/route'
import * as contactBulk from '@/app/api/network/contacts/bulk/route'
import * as importRoute from '@/app/api/network/import/route'
import * as sequences from '@/app/api/network/contacts/[id]/sequences/route'
import { withoutNetworkUnlock } from './network-unlock-footprint'

const LOC = 'a0000000-0000-4000-8000-000000000001'
const ID = 'a1000000-0000-4000-8000-0000000000c1'
const req = (url: string, body?: any) => { const u = new URL(url, 'http://x'); return { nextUrl: u, url: u.toString(), json: async () => body, text: async () => JSON.stringify(body) } as any }
const p = { params: Promise.resolve({ id: ID }) }
const HANDLERS: [string, () => Promise<Response>][] = [
  ['GET list', () => list.GET(req(`/x?location_id=${LOC}`))],
  ['GET nurturing', () => nurturing.GET(req(`/x?location_id=${LOC}`))],
  ['GET counts', () => counts.GET(req(`/x?location_id=${LOC}`))],
  ['GET nurturing/[id]', () => person.GET(req('/x'), p)],
  ['POST follow-up', () => followUp.POST(req('/x', { due_on: '2026-12-01', note: 'x' }), p)],
  ['POST nurturing/bulk', () => nurtureBulk.POST(req('/x', { location_id: LOC, action: 'tag_add', tag_id: ID, selection: { ids: [ID] }, dry_run: true }))],
  ['POST nurturing/add', () => nurtureAdd.POST(req('/x', { location_id: LOC, first_name: 'X', email: 'x@example.com' }))],
  ['GET overview', () => overview.GET()],
  ['POST contacts', () => add.POST(req('/x', { location_id: LOC, name: 'X' }))],
  ['GET contacts/[id]', () => contact.GET(req('/x'), p)],
  ['PATCH contacts/[id]', () => contact.PATCH(req('/x', { changes: {} }), p)],
  // Partner emails slice 5: a partner's sequences (start / stop).
  ['GET contacts/[id]/sequences', () => sequences.GET(req('/x'), p)],
  ['POST contacts/[id]/sequences', () => sequences.POST(req('/x', { pathKey: 'partner-introduction', confirmed: true }), p)],
  ['DELETE contacts/[id]/sequences', () => sequences.DELETE(req('/x', { pathKey: 'partner-introduction', confirmed: true }), p)],
  ['POST contacts/bulk', () => contactBulk.POST(req('/x', { location_id: LOC, ids: [ID], action: 'level', value: 'power', confirmed: true }))],
  ['GET import', () => importRoute.GET(req(`/x?location_id=${LOC}`))],
  ['POST import', () => importRoute.POST(req('/x', { location_id: LOC, csv: 'Name\nX\n', mode: 'check' }))],
]

beforeEach(() => { h.state.calls = [] })

describe('the gate, at a location that has not unlocked Network', () => {
  it('only super admins and corporate see Network everywhere', () => {
    expect([...NETWORK_EVERYWHERE_ROLES]).toEqual(['super_admin', 'admin', 'corporate'])
  })
  // The fake database has no location row, so LOC reads as locked.
  for (const role of ['owner', 'manager', 'lite_user']) {
    for (const [name, run] of HANDLERS) {
      it(`${role} · ${name} → 403, and nothing read but their own location`, async () => {
        h.state.hubUser = { id: 'me', role, location_id: LOC }
        const res = await run()
        expect(res.status).toBe(403)
        expect(h.state.calls.filter((c: any) => c.client === 'service').map((c: any) => c.table)).toEqual(['locations'])
      })
    }
  }
  for (const [name, run] of HANDLERS) {
    it(`admin (corporate) · ${name} → through the gate, with no location of their own`, async () => {
      h.state.hubUser = { id: 'me', role: 'admin', location_id: null }
      const res = await run()
      expect((await res.json().catch(() => ({})))?.error).not.toBe('forbidden')
    })
  }
})

describe('every Network route asks the gate first, then the location rule', () => {
  const root = join(process.cwd(), 'app/api/network')
  const files: string[] = []
  const walk = (d: string) => { for (const f of readdirSync(d)) { const x = join(d, f); statSync(x).isDirectory() ? walk(x) : f === 'route.ts' && files.push(x) } }
  walk(root)
  // Partner emails slice 5 added contacts/[id]/sequences (GET, POST, DELETE).
  // 2026-11-25: counts (GET), the two numbers on the tabs.
  // 2026-11-28: nurturing/add (POST), FL-135's Add on the Nurturing tab.
  it('there are 14 route files, 18 handlers', () => {
    expect(files.length).toBe(14)
    const handlers = files.flatMap((f) => readFileSync(f, 'utf8').match(/export async function (GET|POST|PATCH|PUT|DELETE)\b/g) || [])
    expect(handlers.length).toBe(18)
  })
  for (const f of files) {
    const rel = f.slice(root.length + 1)
    if (rel === 'summary/route.ts') continue // the old screen's route: location-checked through lib/crm, unchanged (fingerprinted below)
    it(`${rel}: gate, then lib/network/route-access`, () => {
      const src = readFileSync(f, 'utf8')
      expect(src).toMatch(/callerMaySeeNewNetwork\(caller, supabaseService\)/)
      expect(src).toMatch(/from '@\/lib\/network\/route-access'/)
      expect(src.indexOf('callerMaySeeNewNetwork(caller, supabaseService)')).toBeLessThan(src.search(/(mayReadNetworkLocation|maySeeAllNetworkLocations|networkWriteVerdict|mayRemindNetworkLocation)\(/))
    })
  }
})

describe('nothing outside Network changes', () => {
  // sha256 (first 16) as of 9245454, the commit before owner-safe routes.
  const PINNED: Record<string, string> = {
    'lib/crm.ts': '0f15c0b894575bbc',
    'lib/read-only-access.ts': '5401c65cf277c0bf',
    'app/api/network/summary/route.ts': '075d9fd79131455d',
    // Refreshed ON PURPOSE 2026-12-11 (Kevin): the Network unlock rewrote the gate — super admins and
    // corporate everywhere, everyone else once their location unlocks it. Was 2c76af86bf29a472.
    'lib/network/access.ts': '5d0490d4485fbd22',
  }
  for (const [f, sha] of Object.entries(PINNED)) {
    it(`${f} is byte for byte unchanged`, () => {
      expect(createHash('sha256').update(withoutNotFoundFix(f, withoutNetworkUnlock(f, readFileSync(join(process.cwd(), f), 'utf8')))).digest('hex').slice(0, 16)).toBe(sha)
    })
  }
})

// @vitest-environment node
//
// THE HELP SECTION'S SERVER CONTRACT.
//
//   · an owner's GET carries no draft item, no empty topic, no empty section
//   · an editor's GET carries drafts (marked) and the deleted list
//   · an owner cannot reach ANY authoring route directly — POST, PATCH,
//     DELETE, move, sign all 403 (401 when signed out)
//   · an editor's POST lands the row at the bottom of its level
//   · the sign route refuses an over-limit or wrong-type file in words
//   · a missing help_entries table degrades to an empty tree, never a 500
//   · move to another topic or section: each guard rail refused on its own,
//     the row lands last, both levels renumber, PATCH still pins the parent
//   · deleting a section hides all under it; restoring brings it all back
//   · the pure helpers: tree build, reorder swap, step parsing, input rules
//   · the ask strip's help_entry_id survives the feedback context whitelist
//   · /help is a Hub route: URL ↔ nav both ways
import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  buildHelpTree, deletedRoots, moveSibling, planReparent, reparentProblem, stepsText, normalizeEntryInput,
  helpMediaUrl, helpBreadcrumb, isHelpEditorRole, isMissingHelpTable, mediaLimitProblem,
  HELP_VIDEO_MAX_BYTES, HELP_IMAGE_MAX_BYTES, HELP_LIMITS,
} from '@/lib/help-content'
import { buildSafeContext } from '@/lib/feedback-context'
import { parseHubUrl, NAV_TO_URL, ROUTE_TO_NAV, navScreenLabel } from '@/components/hive/shared/hubUrl'

// ── a recording Supabase double ───────────────────────────────────────
const h = vi.hoisted(() => {
  const state: any = {
    user: { id: 'u-owner' },
    role: 'owner',
    respond: (_ctx: any) => ({ data: null, error: null }),
    calls: [] as any[],
    signResult: { data: { token: 'tok-1', signedUrl: 'https://x/upload' }, error: null },
  }
  const makeBuilder = (table: string, client: 'session' | 'service') => {
    const ctx: any = { table, client, op: 'select', filters: {}, isNull: {}, payload: null, order: null, limit: null, cols: null }
    const b: any = {}
    const chain = (fn: (...a: any[]) => void) => (...a: any[]) => { fn(...a); return b }
    b.select = chain((cols?: any) => { if (ctx.op === 'select') ctx.cols = cols })
    b.insert = chain((p: any) => { ctx.op = 'insert'; ctx.payload = p })
    b.update = chain((p: any) => { ctx.op = 'update'; ctx.payload = p })
    b.eq = chain((c: string, v: any) => { ctx.filters[c] = v })
    b.is = chain((c: string, v: any) => { ctx.isNull[c] = v })
    b.order = chain((c: string, o: any) => { ctx.order = { c, ...o } })
    b.limit = chain((n: number) => { ctx.limit = n })
    const resolve = () => { state.calls.push(ctx); return Promise.resolve(state.respond(ctx)) }
    b.single = resolve
    b.maybeSingle = resolve
    b.then = (res: any, rej: any) => resolve().then(res, rej)
    return b
  }
  return { state, makeBuilder }
})

vi.mock('@/lib/supabase-service', () => ({
  supabaseService: {
    from: (t: string) => h.makeBuilder(t, 'service'),
    storage: { from: (_b: string) => ({ createSignedUploadUrl: async (_p: string) => h.state.signResult }) },
  },
}))
vi.mock('@/lib/supabase-server', () => ({
  createServerSupabaseClient: async () => ({
    auth: { getUser: async () => ({ data: { user: h.state.user } }) },
    from: (t: string) => {
      const b = h.makeBuilder(t, 'session')
      if (t === 'hub_users') {
        b.single = async () => ({ data: h.state.user ? { role: h.state.role } : null, error: null })
      }
      return b
    },
  }),
}))

import { GET, POST } from '@/app/api/help/entries/route'
import { PATCH, DELETE } from '@/app/api/help/entries/[id]/route'
import { POST as MOVE } from '@/app/api/help/entries/[id]/move/route'
import { POST as SIGN } from '@/app/api/help/media/sign/route'

const req = (method: string, body?: any, url = 'http://x/api/help/entries') =>
  new Request(url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }) as any

const row = (over: any) => ({
  id: 'x', kind: 'item', parent_id: null, position: 0, title: 'Row', status: 'published',
  deleted_at: null, steps: [], media_kind: null, media_path: null, lead: null, callout: null, ...over,
})

// Getting started › Connect Jobber › {published, draft}; Home › (empty topic)
const ROWS = [
  row({ id: 's1', kind: 'section', title: 'Getting started', position: 0 }),
  row({ id: 's2', kind: 'section', title: 'Home', position: 1 }),
  row({ id: 't1', kind: 'topic', parent_id: 's1', title: 'Connect Jobber', position: 0 }),
  row({ id: 't2', kind: 'topic', parent_id: 's2', title: 'Empty topic', position: 0 }),
  row({ id: 'i1', kind: 'item', parent_id: 't1', title: 'Turn on alerts', position: 0, media_kind: 'video', media_path: 'video/a.mp4', steps: ['Open Settings', 'Tap Notifications'] }),
  row({ id: 'i2', kind: 'item', parent_id: 't1', title: 'Half written', position: 1, status: 'draft' }),
  row({ id: 'i3', kind: 'item', parent_id: 't1', title: 'Gone', position: 2, deleted_at: '2026-09-01T00:00:00Z' }),
]

beforeEach(() => {
  h.state.user = { id: 'u-owner' }
  h.state.role = 'owner'
  h.state.calls = []
  h.state.respond = (ctx: any) => {
    if (ctx.table === 'help_entries' && ctx.op === 'select') return { data: ROWS, error: null }
    return { data: null, error: null }
  }
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
})

// ─── who sees what ────────────────────────────────────────────────────

describe('GET /api/help/entries', () => {
  it('an owner gets published items only — no draft, no empty topic or section, no deleted list', async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.canEdit).toBe(false)
    expect(body.deleted).toEqual([])
    expect(body.sections.map((s: any) => s.title)).toEqual(['Getting started'])
    const items = body.sections[0].children[0].children
    expect(items.map((i: any) => i.title)).toEqual(['Turn on alerts'])
    expect(JSON.stringify(body)).not.toContain('Half written')
    expect(JSON.stringify(body)).not.toContain('Gone')
    expect(items[0].media_url).toBe('https://proj.supabase.co/storage/v1/object/public/help-media/video/a.mp4')
  })

  it('a corporate user (db role admin) gets the draft, marked, plus the deleted list', async () => {
    h.state.role = 'admin'
    const body = await (await GET()).json()
    expect(body.canEdit).toBe(true)
    const items = body.sections[0].children[0].children
    expect(items.map((i: any) => [i.title, i.status])).toEqual([['Turn on alerts', 'published'], ['Half written', 'draft']])
    expect(body.sections.map((s: any) => s.title)).toEqual(['Getting started', 'Home'])
    expect(body.deleted).toEqual([{ id: 'i3', kind: 'item', title: 'Gone', deleted_at: '2026-09-01T00:00:00Z', where: 'Getting started › Connect Jobber' }])
  })

  it('a super admin is an editor too', async () => {
    h.state.role = 'super_admin'
    const body = await (await GET()).json()
    expect(body.canEdit).toBe(true)
    expect(JSON.stringify(body)).toContain('Half written')
  })

  it('signed out → 401', async () => {
    h.state.user = null
    expect((await GET()).status).toBe(401)
  })

  it('before the migration runs, the tree is empty and flagged — not a 500', async () => {
    h.state.respond = () => ({ data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.help_entries' in the schema cache" } })
    const res = await GET()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ sections: [], deleted: [], canEdit: false, notSetUp: true })
  })
})

// ─── the authoring routes are closed to owners, at the route ─────────

describe('an owner cannot reach the authoring routes directly', () => {
  const params = { params: { id: 'i1' } }
  it('POST / PATCH / DELETE / move / sign all 403 for owner, manager and lite_user', async () => {
    for (const role of ['owner', 'manager', 'lite_user']) {
      h.state.role = role
      expect((await POST(req('POST', { kind: 'section', title: 'X' }))).status, `POST as ${role}`).toBe(403)
      expect((await PATCH(req('PATCH', { title: 'Y' }), params)).status, `PATCH as ${role}`).toBe(403)
      expect((await DELETE(req('DELETE'), params)).status, `DELETE as ${role}`).toBe(403)
      expect((await MOVE(req('POST', { direction: 'up' }), params)).status, `move as ${role}`).toBe(403)
      expect((await MOVE(req('POST', { parent_id: 't2' }), params)).status, `move-to as ${role}`).toBe(403)
      expect((await SIGN(req('POST', { name: 'a.mp4', type: 'video/mp4', size: 1000 }))).status, `sign as ${role}`).toBe(403)
    }
    // and nothing was written
    expect(h.state.calls.filter(c => c.client === 'service' && c.op !== 'select')).toEqual([])
  })

  it('signed out → 401 on every one', async () => {
    h.state.user = null
    expect((await POST(req('POST', { kind: 'section', title: 'X' }))).status).toBe(401)
    expect((await PATCH(req('PATCH', { title: 'Y' }), params)).status).toBe(401)
    expect((await DELETE(req('DELETE'), params)).status).toBe(401)
    expect((await MOVE(req('POST', { direction: 'up' }), params)).status).toBe(401)
    expect((await MOVE(req('POST', { parent_id: 't2' }), params)).status).toBe(401)
    expect((await SIGN(req('POST', { name: 'a.mp4', type: 'video/mp4', size: 1000 }))).status).toBe(401)
  })
})

// ─── editors can write ────────────────────────────────────────────────

describe('an editor writes', () => {
  beforeEach(() => { h.state.role = 'admin'; h.state.user = { id: 'u-corp' } })

  it('POST adds an item at the bottom of its topic, as a draft when asked', async () => {
    h.state.respond = (ctx: any) => {
      if (ctx.op === 'select' && ctx.filters.id === 't1') return { data: { id: 't1', kind: 'topic', deleted_at: null }, error: null }
      if (ctx.op === 'select' && ctx.cols === 'position') return { data: { position: 4 }, error: null }
      if (ctx.op === 'insert') return { data: { id: 'new', ...ctx.payload }, error: null }
      return { data: null, error: null }
    }
    const res = await POST(req('POST', { kind: 'item', parent_id: 't1', title: '  Turn on alerts ', lead: 'One line', steps: '1. Open Settings\r\n2. Tap Notifications\n\n', callout: 'Only the assignee', status: 'draft', media_kind: 'image', media_path: 'image/abc.png' }))
    expect(res.status).toBe(201)
    const ins = h.state.calls.find(c => c.op === 'insert')
    expect(ins.payload).toMatchObject({
      kind: 'item', parent_id: 't1', title: 'Turn on alerts', lead: 'One line',
      steps: '1. Open Settings\n2. Tap Notifications', callout: 'Only the assignee', status: 'draft',
      media_kind: 'image', media_path: 'image/abc.png', position: 5, created_by: 'u-corp',
    })
  })

  it('POST refuses an item under a section (items live under topics)', async () => {
    h.state.respond = (ctx: any) => {
      if (ctx.op === 'select' && ctx.filters.id === 's1') return { data: { id: 's1', kind: 'section', deleted_at: null }, error: null }
      return { data: null, error: null }
    }
    const res = await POST(req('POST', { kind: 'item', parent_id: 's1', title: 'X' }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('must sit under a topic')
  })

  it('DELETE is soft — an update that stamps deleted_at, never a delete', async () => {
    h.state.respond = (ctx: any) => ctx.op === 'update' ? { data: { id: 'i1', kind: 'item', title: 'Turn on alerts', deleted_at: ctx.payload.deleted_at }, error: null } : { data: null, error: null }
    const res = await DELETE(req('DELETE'), { params: { id: 'i1' } })
    expect(res.status).toBe(200)
    const upd = h.state.calls.find(c => c.op === 'update')
    expect(upd.payload.deleted_at).toBeTruthy()
    expect(upd.isNull.deleted_at).toBeNull()
    expect(h.state.calls.some(c => c.op === 'delete')).toBe(false)
  })

  it('PATCH { restore: true } clears the stamp and touches nothing else', async () => {
    h.state.respond = (ctx: any) => {
      if (ctx.op === 'select') return { data: ROWS.find(r => r.id === 'i3'), error: null }
      if (ctx.op === 'update') return { data: { id: 'i3', deleted_at: null }, error: null }
      return { data: null, error: null }
    }
    const res = await PATCH(req('PATCH', { restore: true }), { params: { id: 'i3' } })
    expect(res.status).toBe(200)
    const upd = h.state.calls.find(c => c.op === 'update')
    expect(Object.keys(upd.payload).sort()).toEqual(['deleted_at', 'updated_at', 'updated_by'])
    expect(upd.payload.deleted_at).toBeNull()
  })

  it('PATCH re-validates the whole row and can publish a draft', async () => {
    h.state.respond = (ctx: any) => {
      if (ctx.op === 'select') return { data: ROWS.find(r => r.id === 'i2'), error: null }
      if (ctx.op === 'update') return { data: { id: 'i2', ...ctx.payload }, error: null }
      return { data: null, error: null }
    }
    const res = await PATCH(req('PATCH', { title: 'Now written', steps: ['Do this'], status: 'published' }), { params: { id: 'i2' } })
    expect(res.status).toBe(200)
    const upd = h.state.calls.find(c => c.op === 'update')
    expect(upd.payload).toMatchObject({ title: 'Now written', steps: 'Do this', status: 'published' })
  })

  it('move swaps positions with the neighbour and renumbers the level', async () => {
    const siblings = ROWS.filter(r => r.parent_id === 't1' && !r.deleted_at)
    h.state.respond = (ctx: any) => {
      if (ctx.op === 'select' && ctx.filters.id === 'i2') return { data: { id: 'i2', parent_id: 't1' }, error: null }
      if (ctx.op === 'select') return { data: siblings, error: null }
      return { data: null, error: null }
    }
    const res = await MOVE(req('POST', { direction: 'up' }), { params: { id: 'i2' } })
    expect(await res.json()).toMatchObject({ ok: true, moved: true })
    const writes = h.state.calls.filter(c => c.op === 'update').map(c => [c.filters.id, c.payload.position])
    expect(writes).toEqual([['i1', 1], ['i2', 0]])
  })
})

// ─── move to another topic or section (FL-420) ───────────────────────
//
// A STATEFUL table behind the same double: updates really change the rows,
// so a move or a delete can be followed by a GET and checked the way an
// owner or an editor would see it.
function liveTable(seed: any[]) {
  const table = seed.map(r => ({ ...r, created_at: r.created_at ?? '2026-09-01T00:00:00Z' }))
  h.state.respond = (ctx: any) => {
    if (ctx.table !== 'help_entries') return { data: null, error: null }
    const match = (r: any) => Object.entries(ctx.filters).every(([k, v]) => r[k] === v)
      && Object.entries(ctx.isNull).every(([k, v]) => r[k] === v)
    if (ctx.op === 'select') {
      const rows = table.filter(match)
      return { data: ctx.filters.id ? (rows[0] ?? null) : rows.map(r => ({ ...r })), error: null }
    }
    if (ctx.op === 'update') {
      const hit = table.filter(match)
      for (const r of hit) Object.assign(r, ctx.payload)
      return { data: hit[0] ? { ...hit[0] } : null, error: null }
    }
    return { data: null, error: null }
  }
  return table
}
const moveTo = (id: string, parent_id: string) => MOVE(req('POST', { parent_id }), { params: { id } })
const writesOf = () => h.state.calls.filter(c => c.op === 'update')

describe('move to another topic or section', () => {
  beforeEach(() => { h.state.role = 'admin'; h.state.user = { id: 'u-corp' } })

  it('an ITEM moves to a topic in another section: it lands at the bottom, both topics are renumbered 0..n-1', async () => {
    const table = liveTable([...ROWS,
      row({ id: 'i4', kind: 'item', parent_id: 't2', title: 'Already here', position: 5 }),
      row({ id: 'i5', kind: 'item', parent_id: 't2', title: 'Also here', position: 5, created_at: '2026-10-01T00:00:00Z' }),
    ])
    const res = await moveTo('i1', 't2')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, moved: true, parent_id: 't2' })
    const get = (id: string) => table.find(r => r.id === id)!
    expect([get('i1').parent_id, get('i1').position]).toEqual(['t2', 2])
    expect(get('i1').updated_by).toBe('u-corp')
    expect([get('i4').position, get('i5').position]).toEqual([0, 1])   // two 5s come apart
    expect(get('i2').position).toBe(0)                                  // the gap it left closes
    expect(get('i3').position).toBe(2)                                  // a deleted row is left alone
    // and the editor's tree shows it there, last
    const body = await (await GET()).json()
    const home = body.sections.find((s: any) => s.id === 's2')
    expect(home.children[0].children.map((i: any) => i.title)).toEqual(['Already here', 'Also here', 'Turn on alerts'])
    expect(body.sections[0].children[0].children.map((i: any) => i.title)).toEqual(['Half written'])
  })

  it('a TOPIC moves to another section, taking its items with it', async () => {
    const table = liveTable(ROWS)
    expect((await moveTo('t1', 's2')).status).toBe(200)
    expect(table.find(r => r.id === 't1')).toMatchObject({ parent_id: 's2', position: 1 })
    expect(table.find(r => r.id === 't2')!.position).toBe(0)
    // its items did not change parent: they ride along under the topic
    expect(table.filter(r => r.parent_id === 't1').map(r => r.id).sort()).toEqual(['i1', 'i2', 'i3'])
    const body = await (await GET()).json()
    expect(body.sections.find((s: any) => s.id === 's2').children.map((t: any) => t.title)).toEqual(['Empty topic', 'Connect Jobber'])
    expect(body.sections.find((s: any) => s.id === 's2').children[1].children.map((i: any) => i.title)).toEqual(['Turn on alerts', 'Half written'])
  })

  // Each guard rail on its own: a refusal in words, a 400, and NOTHING written.
  const refused = async (id: string, to: string, words: string, seed = ROWS) => {
    liveTable(seed)
    h.state.calls = []
    const res = await moveTo(id, to)
    expect(res.status, `${id} → ${to}`).toBe(400)
    expect((await res.json()).error).toBe(words)
    expect(writesOf(), `${id} → ${to} wrote`).toEqual([])
  }

  it('guard: a SECTION never moves into anything', async () => {
    await refused('s1', 's2', 'A section can’t move into anything. Use Move up or Move down.')
  })
  it('guard: a topic goes only into a section — not into a topic', async () => {
    await refused('t1', 't2', 'A topic can only go into a section.')
  })
  it('guard: an item goes only into a topic — not into a section', async () => {
    await refused('i1', 's2', 'An item can only go into a topic.')
  })
  it('guard: an item cannot go into another item', async () => {
    await refused('i1', 'i2', 'An item can only go into a topic.')
  })
  it('guard: nothing moves into itself', async () => {
    await refused('t1', 't1', 'It can’t move into itself.')
  })
  it('guard: nothing moves into something inside itself', async () => {
    // Only reachable if a row already sits under the wrong kind — the
    // database CHECK allows a topic whose parent is an item. Moving that
    // item into "its" topic would make a loop that hides both forever.
    await refused('i1', 'tX', 'It can’t move into something inside itself.', [...ROWS,
      row({ id: 'tX', kind: 'topic', parent_id: 'i1', title: 'Misfiled topic', position: 0 })])
  })
  it('guard: nothing moves into a deleted topic, or a topic inside a deleted section', async () => {
    await refused('i1', 't2', 'That place is deleted. Restore it first.', ROWS.map(r => r.id === 't2' ? { ...r, deleted_at: '2026-12-01T00:00:00Z' } : r))
    await refused('i1', 't2', 'That place is deleted. Restore it first.', ROWS.map(r => r.id === 's2' ? { ...r, deleted_at: '2026-12-01T00:00:00Z' } : r))
  })
  it('guard: not "into" the topic it is already in', async () => {
    await refused('i1', 't1', 'It’s already in that topic.')
  })
  it('guard: a place that is not there', async () => {
    await refused('i1', 'nope', 'That place isn’t there any more.')
  })
  it('a row that is not there is a 404; no parent_id is a 400', async () => {
    liveTable(ROWS)
    expect((await moveTo('nope', 't2')).status).toBe(404)
    expect((await moveTo('i1', '')).status).toBe(400)
    expect(writesOf()).toEqual([])
  })

  it('PATCH still cannot change a parent — only the move route can', async () => {
    const table = liveTable(ROWS)
    const res = await PATCH(req('PATCH', { title: 'Renamed', parent_id: 't2', kind: 'topic' }), { params: { id: 'i1' } })
    expect(res.status).toBe(200)
    expect(table.find(r => r.id === 'i1')).toMatchObject({ title: 'Renamed', parent_id: 't1', kind: 'item' })
    expect(writesOf()[0].payload).not.toHaveProperty('parent_id')
  })
})

// ─── delete a section, restore it ─────────────────────────────────────

describe('deleting a section hides everything under it; restoring brings it all back', () => {
  it('through the real routes, as an owner and as an editor would see it', async () => {
    const table = liveTable(ROWS)
    const view = async (role: string) => { h.state.role = role; return (await GET()).json() }
    const before = { owner: await view('owner'), editor: await view('admin') }

    h.state.role = 'admin'; h.state.user = { id: 'u-corp' }
    expect((await DELETE(req('DELETE'), { params: { id: 's1' } })).status).toBe(200)
    // ONE row was stamped; its topic and items were not touched
    expect(table.filter(r => r.deleted_at).map(r => r.id).sort()).toEqual(['i3', 's1'])

    const ownerAfter = await view('owner')
    for (const gone of ['Getting started', 'Connect Jobber', 'Turn on alerts']) expect(JSON.stringify(ownerAfter)).not.toContain(gone)
    const editorAfter = await view('admin')
    expect(editorAfter.sections.map((s: any) => s.title)).toEqual(['Home'])
    expect(JSON.stringify(editorAfter.sections)).not.toContain('Turn on alerts')
    // Recently deleted lists the section once — not its topic and items as
    // well — and the item deleted earlier inside it is folded in under it
    expect(editorAfter.deleted.map((d: any) => d.id)).toEqual(['s1'])

    expect((await PATCH(req('PATCH', { restore: true }), { params: { id: 's1' } })).status).toBe(200)
    // everything is back exactly as it was, for both — apart from the
    // section's own "last changed by / at" stamp, which restore writes
    const unstamp = (v: any) => JSON.parse(JSON.stringify(v), (k, x) => (k === 'updated_at' || k === 'updated_by') ? undefined : x)
    expect(unstamp(await view('owner'))).toEqual(unstamp(before.owner))
    expect(unstamp(await view('admin'))).toEqual(unstamp(before.editor))
    expect(table.filter(r => r.deleted_at).map(r => r.id)).toEqual(['i3'])
  })
})

// ─── the upload gate ──────────────────────────────────────────────────

describe('POST /api/help/media/sign', () => {
  beforeEach(() => { h.state.role = 'super_admin'; h.state.user = { id: 'u-kevin' } })

  it('mints a token and a public URL for a video within limits', async () => {
    const res = await SIGN(req('POST', { name: 'clip.mov', type: 'video/quicktime', size: 40 * 1024 * 1024, seconds: 61 }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.kind).toBe('video')
    expect(body.path).toMatch(/^video\/[0-9a-f-]{36}\.mov$/)
    expect(body.token).toBe('tok-1')
    expect(body.publicUrl).toBe(`https://proj.supabase.co/storage/v1/object/public/help-media/${body.path}`)
  })

  it('refuses a video over 100 MB, or over two minutes, in words — 413', async () => {
    const big = await SIGN(req('POST', { name: 'a.mp4', type: 'video/mp4', size: HELP_VIDEO_MAX_BYTES + 1 }))
    expect(big.status).toBe(413)
    expect((await big.json()).error).toContain('over 100 MB')
    const long = await SIGN(req('POST', { name: 'a.mp4', type: 'video/mp4', size: 1000, seconds: 200 }))
    expect(long.status).toBe(413)
    expect((await long.json()).error).toContain('two minutes')
  })

  it('refuses a screenshot over 10 MB and a type that is neither video nor image', async () => {
    expect((await SIGN(req('POST', { name: 'a.png', type: 'image/png', size: HELP_IMAGE_MAX_BYTES + 1 }))).status).toBe(413)
    const pdf = await SIGN(req('POST', { name: 'a.pdf', type: 'application/pdf', size: 10 }))
    expect(pdf.status).toBe(400)
    expect((await pdf.json()).error).toContain('isn’t supported')
  })

  it('says so when the bucket is missing (migration not run)', async () => {
    h.state.signResult = { data: null, error: { message: 'Bucket not found' } }
    const res = await SIGN(req('POST', { name: 'a.mp4', type: 'video/mp4', size: 10 }))
    expect(res.status).toBe(503)
    expect((await res.json()).error).toContain('help_entries.sql')
    h.state.signResult = { data: { token: 'tok-1', signedUrl: 'https://x/upload' }, error: null }
  })
})

// ─── pure helpers ─────────────────────────────────────────────────────

describe('lib/help-content', () => {
  it('editor roles are the two database roles behind Super Admin and Corporate', () => {
    expect(isHelpEditorRole('super_admin')).toBe(true)
    expect(isHelpEditorRole('admin')).toBe(true)
    for (const r of ['owner', 'manager', 'lite_user', 'corporate', '', null]) expect(isHelpEditorRole(r)).toBe(false)
  })

  it('buildHelpTree hides drafts and empty containers for owners, keeps them for editors, and drops deleted subtrees for both', () => {
    const owner = buildHelpTree(ROWS as any, { includeDrafts: false })
    expect(owner.map(s => s.title)).toEqual(['Getting started'])
    expect(owner[0].children[0].children.map(i => i.title)).toEqual(['Turn on alerts'])
    const editor = buildHelpTree(ROWS as any, { includeDrafts: true })
    expect(editor.map(s => s.title)).toEqual(['Getting started', 'Home'])
    expect(editor[0].children[0].children.map(i => i.title)).toEqual(['Turn on alerts', 'Half written'])
    // a deleted SECTION takes its topics and items with it
    const rows = ROWS.map(r => r.id === 's1' ? { ...r, deleted_at: '2026-09-01T00:00:00Z' } : r)
    expect(buildHelpTree(rows as any, { includeDrafts: true }).map(s => s.title)).toEqual(['Home'])
    expect(deletedRoots(rows as any).map(r => r.id)).toEqual(['s1'])
  })

  it('planReparent: the moved row goes last in its new level; both levels renumber 0..n-1; deleted rows are not written', () => {
    const rows = [
      { id: 'a', kind: 'item', parent_id: 'T1', position: 0 },
      { id: 'b', kind: 'item', parent_id: 'T1', position: 4 },
      { id: 'c', kind: 'item', parent_id: 'T1', position: 9 },
      { id: 'x', kind: 'item', parent_id: 'T2', position: 3 },
      { id: 'y', kind: 'item', parent_id: 'T2', position: 3, created_at: '2026-12-02' },
      { id: 'z', kind: 'item', parent_id: 'T2', position: 1, deleted_at: '2026-12-01' },
    ] as any
    expect(planReparent(rows, 'b', 'T2')).toEqual([
      { id: 'b', parent_id: 'T2', position: 2 },
      { id: 'x', position: 0 }, { id: 'y', position: 1 },
      { id: 'a', position: 0 }, { id: 'c', position: 1 },
    ])
    expect(reparentProblem(rows, 'b', 'T2')).toBe('That place isn’t there any more.') // T2 itself is not in this list
  })

  it('moveSibling swaps with the neighbour and returns null at the edge', () => {
    const sib = [{ id: 'a', position: 0 }, { id: 'b', position: 1 }, { id: 'c', position: 1 }] as any
    expect(moveSibling(sib, 'a', 'up')).toBeNull()
    expect(moveSibling(sib, 'c', 'down')).toBeNull()
    expect(moveSibling(sib, 'c', 'up')).toEqual([{ id: 'a', position: 0 }, { id: 'b', position: 2 }, { id: 'c', position: 1 }])
  })

  it('stepsText keeps free text exactly as typed — the editor\'s own numbering, bullets and blank lines stay', () => {
    const typed = '1. Open Settings\n2. Tap Notifications\n\nNote:\n  - only the assignee is told\n  • nobody else'
    expect(stepsText(typed)).toBe(typed)
    expect(stepsText('\n\n  indented first line\r\nsecond\n\n  ')).toBe('  indented first line\nsecond')
    expect(stepsText(null)).toBe('')
    expect(stepsText(undefined)).toBe('')
    expect(stepsText([])).toBe('')
  })

  it('stepsText reads the OLD stored list as text: every step, in order, one per line', () => {
    expect(stepsText(['Open Settings', 'Tap Notifications', 'Turn it on'])).toBe('Open Settings\nTap Notifications\nTurn it on')
    const old = Array.from({ length: 30 }, (_, i) => `Old step ${i + 1}`)
    expect(stepsText(old).split('\n')).toEqual(old)
  })

  it('the step-by-step has NO limit: 500 lines and a 5,000-character line survive a save whole', async () => {
    const lines = Array.from({ length: 500 }, (_, i) => `${i + 1}. Step number ${i + 1}`)
    lines[40] = '41. ' + 'x'.repeat(5000)
    const typed = lines.join('\n')
    const { input } = normalizeEntryInput({ kind: 'item', parent_id: 't1', title: 'Long one', steps: typed })
    expect(input!.steps).toBe(typed)
    expect(input!.steps.split('\n')).toHaveLength(500)
    // and it comes back out of the tree whole, for an owner
    const tree = buildHelpTree([
      row({ id: 's', kind: 'section', title: 'S' }),
      row({ id: 't', kind: 'topic', parent_id: 's', title: 'T' }),
      row({ id: 'i', kind: 'item', parent_id: 't', title: 'Long one', steps: typed }),
    ] as any, { includeDrafts: false })
    expect(tree[0].children[0].children[0].steps).toBe(typed)
    // no cap is left in the shared rules for anything to reach for
    expect(Object.keys(HELP_LIMITS)).toEqual(['title', 'lead', 'callout', 'icon'])
    const src = fs.readFileSync(path.join(process.cwd(), 'lib/help-content.ts'), 'utf8')
    expect(src).not.toMatch(/slice\(0,\s*HELP_LIMITS\.steps?\)/)
  })

  it('normalizeEntryInput enforces the shape rules in words', () => {
    expect(normalizeEntryInput({ kind: 'section', title: '' }).problem).toBe('A title is required.')
    expect(normalizeEntryInput({ kind: 'topic', title: 'T' }).problem).toBe('A topic needs a parent.')
    expect(normalizeEntryInput({ kind: 'section', title: 'S', parent_id: 'x' }).problem).toBe('A section has no parent.')
    expect(normalizeEntryInput({ kind: 'item', title: 'I', parent_id: 't', media_kind: 'video' }).problem).toBe('Media needs both a kind and a path.')
    expect(normalizeEntryInput({ kind: 'item', title: 'I', parent_id: 't', media_kind: 'video', media_path: 'image/x.png' }).problem).toBe('invalid media path')
    // sections and topics are always published, whatever the body says
    expect(normalizeEntryInput({ kind: 'topic', title: 'T', parent_id: 's', status: 'draft' }).input!.status).toBe('published')
    expect(normalizeEntryInput({ kind: 'item', title: 'I', parent_id: 't', status: 'draft' }).input!.status).toBe('draft')
  })

  it('media limits and URLs', () => {
    expect(mediaLimitProblem('video', 10, 119)).toBeNull()
    expect(mediaLimitProblem('video', 10, null)).toBeNull()
    expect(mediaLimitProblem('image', HELP_IMAGE_MAX_BYTES)).toBeNull()
    expect(helpMediaUrl(null, 'https://p.supabase.co')).toBeNull()
    expect(helpMediaUrl('image/a b.png', 'https://p.supabase.co/')).toBe('https://p.supabase.co/storage/v1/object/public/help-media/image/a%20b.png')
    expect(isMissingHelpTable({ code: '42P01' })).toBe(true)
    expect(isMissingHelpTable({ code: '23505', message: 'duplicate key' })).toBe(false)
  })

  it('helpBreadcrumb joins titles with ›', () => {
    expect(helpBreadcrumb([{ title: 'Getting started' }, null, { title: 'Connect Jobber' }])).toBe('Getting started › Connect Jobber')
  })
})

// ─── the ask strip's context survives the feedback whitelist ─────────

describe('the ask strip context', () => {
  it('help_entry_id is a whitelisted, id-only key', () => {
    expect(buildSafeContext({ origin: 'help_ask_strip', screen: 'Help', help_entry_id: 'i1', name: 'Nope' }))
      .toEqual({ origin: 'help_ask_strip', screen: 'Help', help_entry_id: 'i1' })
  })
})

// ─── /help is a Hub route ─────────────────────────────────────────────

describe('/help in the URL vocabulary', () => {
  it('maps both ways and labels the screen', () => {
    expect(parseHubUrl('/help', '')).toEqual({ nav: 'help', leadId: null, engagementId: null })
    expect(ROUTE_TO_NAV.help).toBe('help')
    expect(NAV_TO_URL.help).toBe('/help')
    expect(navScreenLabel('help')).toBe('Help')
  })
})

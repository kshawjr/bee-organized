// lib/fake-close-db.test-helper.ts
// An in-memory database for the closing-a-location tests (FL-282). Records
// every write. Supports the query shapes lib/location-close*, the review and
// the batch use: eq/neq/is/not/in/gt/overlaps, count + head, range, update /
// delete with count, update(...).select(...) returning the changed rows,
// insert, and tables that do not exist (missing → PGRST205, like PostgREST).

export type FakeState = {
  tables: Record<string, any[]>
  writes: { table: string; op: string; payload?: any }[]
  missing: Set<string>
  failRead: Set<string>
}

export function makeFakeDb() {
  const state: FakeState = { tables: {}, writes: [], missing: new Set(), failRead: new Set() }
  const rowsOf = (t: string) => (state.tables[t] ||= [])

  const makeBuilder = (table: string) => {
    const ctx: any = { op: 'select', filters: [] as ((r: any) => boolean)[], payload: null, head: false, count: false, range: null, cols: '*', returning: false }
    const b: any = {}
    b.select = (cols = '*', opts: any = {}) => {
      if (ctx.op === 'select') { ctx.cols = cols; ctx.head = !!opts.head; ctx.count = opts.count === 'exact' } else ctx.returning = true
      return b
    }
    b.update = (p: any, opts: any = {}) => { ctx.op = 'update'; ctx.payload = p; ctx.count = opts.count === 'exact'; return b }
    b.delete = (opts: any = {}) => { ctx.op = 'delete'; ctx.count = opts.count === 'exact'; return b }
    b.insert = (p: any) => { ctx.op = 'insert'; ctx.payload = p; return b }
    b.eq = (c: string, v: any) => { ctx.filters.push((r: any) => r[c] === v); return b }
    b.neq = (c: string, v: any) => { ctx.filters.push((r: any) => r[c] !== null && r[c] !== undefined && r[c] !== v); return b }
    b.is = (c: string, v: any) => { ctx.filters.push((r: any) => (v === null ? r[c] === null || r[c] === undefined : r[c] === v)); return b }
    b.not = (c: string, op: string, v: any) => {
      if (op !== 'is') throw new Error(`fake: not(${op}) unsupported`)
      ctx.filters.push((r: any) => (v === null ? r[c] !== null && r[c] !== undefined : r[c] !== v))
      return b
    }
    b.in = (c: string, vs: any[]) => { ctx.filters.push((r: any) => vs.includes(r[c])); return b }
    b.gt = (c: string, v: any) => { ctx.filters.push((r: any) => r[c] !== null && r[c] > v); return b }
    b.overlaps = (c: string, vs: any[]) => { ctx.filters.push((r: any) => (r[c] || []).some((x: any) => vs.includes(x))); return b }
    b.order = () => b
    b.limit = () => b
    b.range = (from: number, to: number) => { ctx.range = [from, to]; return b }
    const match = (r: any) => ctx.filters.every((f: any) => f(r))
    const shape = (r: any) => {
      if (table === 'location_zips' && String(ctx.cols).includes('location:locations')) {
        const l = rowsOf('locations').find((x: any) => x.id === r.location_uuid)
        return { zip: r.zip, location: l ? { location_id: l.location_id, name: l.name, lifecycle_status: l.lifecycle_status } : null }
      }
      return { ...r }
    }
    const run = () => {
      if (state.missing.has(table)) return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${table}' in the schema cache` }, count: null }
      if (ctx.op === 'select' && state.failRead.has(table)) return { data: null, error: { code: 'XX000', message: `${table} read exploded` }, count: null }
      const all = rowsOf(table)
      const hit = all.filter(match)
      if (ctx.op === 'update') {
        state.writes.push({ table, op: 'update', payload: ctx.payload })
        hit.forEach((r: any) => Object.assign(r, JSON.parse(JSON.stringify(ctx.payload))))
        return { data: ctx.returning ? hit.map((r: any) => ({ ...r })) : null, error: null, count: ctx.count ? hit.length : null }
      }
      if (ctx.op === 'delete') {
        state.writes.push({ table, op: 'delete' })
        state.tables[table] = all.filter((r: any) => !match(r))
        return { data: null, error: null, count: ctx.count ? hit.length : null }
      }
      if (ctx.op === 'insert') {
        state.writes.push({ table, op: 'insert', payload: ctx.payload })
        all.push({ ...ctx.payload })
        return { data: ctx.payload, error: null }
      }
      const sliced = ctx.range ? hit.slice(ctx.range[0], ctx.range[1] + 1) : hit
      return { data: ctx.head ? null : sliced.map(shape), error: null, count: ctx.count ? hit.length : null }
    }
    const single = () => {
      const r = run()
      return Promise.resolve({ ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data })
    }
    b.maybeSingle = single
    b.single = single
    b.then = (res: any, rej: any) => Promise.resolve(run()).then(res, rej)
    return b
  }
  const db = { from: (t: string) => makeBuilder(t) }
  return { state, rowsOf, db }
}

// One shared instance, so a vi.mock factory and the test see the same tables.
export const sharedFake = makeFakeDb()

// app/api/admin/locations/[id]/close-review/route.ts
//
// The review of a closing location (FL-282) — corporate and admins
// (super_admin, admin). Not the closing owner.
//
//   GET   the review list: people whose open cards are all Request or
//         Estimate, each with a suggested receiving location from their zip
//         (the same suggestion Other's queue shows, lib/route-suggestion),
//         plus how many are pinned by a live job.
//   POST  { action: 'move', lead_ids: [...], destination_id }  → one batch to
//         one location, one email to that location
//         { action: 'close', lead_ids: [...] } → their cards Closed Lost
//
// Every person is re-checked at the moment of sending (lib/location-close-batch).

import { NextResponse } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase-server'
import { supabaseService } from '@/lib/supabase-service'
import { loadReviewList } from '@/lib/location-close-review'
import { canWorkReview, moveReviewBatch, closeReviewBatch } from '@/lib/location-close-batch'
import { liveBatchDeps } from '@/lib/location-close-batch-deps'
import { reviewIsOpen } from '@/lib/location-close'
import { suggestRoutesForReview } from '@/lib/location-close-suggest'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Caller = { refuse: NextResponse } | { me: { id: string; role: string } }

async function caller(): Promise<Caller> {
  const supabase = await createServerSupabaseClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { refuse: NextResponse.json({ error: 'unauthorized' }, { status: 401 }) }
  const { data: me } = await supabase.from('hub_users').select('id, role').eq('id', user.id).single()
  if (!me) return { refuse: NextResponse.json({ error: 'forbidden' }, { status: 403 }) }
  if (!canWorkReview(me.role)) return { refuse: NextResponse.json({ error: 'forbidden_admin_only' }, { status: 403 }) }
  return { me }
}

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  if (!UUID_RE.test(params.id)) return NextResponse.json({ error: 'invalid_location_id' }, { status: 400 })
  const c = await caller()
  if ('refuse' in c) return c.refuse
  try {
    const { data: loc, error } = await supabaseService
      .from('locations').select('id, name, location_id, lifecycle_status, close_record').eq('id', params.id).maybeSingle()
    if (error) throw new Error(error.message)
    if (!loc) return NextResponse.json({ error: 'location_not_found' }, { status: 404 })
    const list = await loadReviewList(supabaseService, loc)
    let suggestions = new Map<string, any>()
    let suggestionError: string | null = null
    try {
      suggestions = await suggestRoutesForReview(list.people.map((p) => ({ id: p.id, zip: p.zip, state: p.state })), loc.location_id)
    } catch (err: any) {
      suggestionError = String(err?.message || err)
    }
    const slugs = new Set<string>()
    for (const s of Array.from(suggestions.values())) for (const o of s?.options ?? []) slugs.add(o.slug)
    const locations: Record<string, string> = {}
    if (slugs.size) {
      const { data: locs } = await supabaseService.from('locations').select('id, location_id').in('location_id', Array.from(slugs))
      for (const l of (locs as any[]) || []) locations[l.location_id] = l.id
    }
    return NextResponse.json({
      location: { id: loc.id, name: loc.name, slug: loc.location_id, lifecycle_status: loc.lifecycle_status },
      review_open: reviewIsOpen(loc as any),
      review_started_at: (loc as any).close_record?.review_started_at ?? null,
      people: list.people.map((p) => ({ ...p, suggestion: suggestions.get(p.id) ?? null })),
      live_job_people: list.live_job_people,
      live_job_with_request_or_estimate: list.live_job_with_request_or_estimate,
      locations,
      suggestion_error: suggestionError,
    })
  } catch (err: any) {
    console.error('[close-review] GET threw', err)
    return NextResponse.json({ error: 'review_read_failed', detail: err?.message || String(err) }, { status: 500 })
  }
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  if (!UUID_RE.test(params.id)) return NextResponse.json({ error: 'invalid_location_id' }, { status: 400 })
  const c = await caller()
  if ('refuse' in c) return c.refuse
  let body: any = {}
  try { body = await req.json() } catch { body = {} }
  const actor = { hubUserId: c.me.id, role: c.me.role }
  const origin = (() => { try { return new URL(req.url).origin } catch { return null } })()
  const baseUrl = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, '') || process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '') || origin
  try {
    if (body?.action === 'move') {
      const out = await moveReviewBatch(supabaseService, { locationId: params.id, destinationId: body.destination_id, leadIds: body.lead_ids, actor, baseUrl }, liveBatchDeps)
      return NextResponse.json(out.body, { status: out.status })
    }
    if (body?.action === 'close') {
      const out = await closeReviewBatch(supabaseService, { locationId: params.id, leadIds: body.lead_ids, actor }, liveBatchDeps)
      return NextResponse.json(out.body, { status: out.status })
    }
    return NextResponse.json({ error: 'unknown_action' }, { status: 400 })
  } catch (err: any) {
    console.error('[close-review] POST threw', err)
    return NextResponse.json({ error: 'batch_threw', detail: err?.message || String(err) }, { status: 500 })
  }
}

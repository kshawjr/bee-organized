// app/api/admin/locations/[id]/close/route.ts
//
// POST /api/admin/locations/:id/close — super_admin only. The three steps of
// closing a location (lib/location-close):
//
//   { mode: 'start_review' }                       Close location: records the
//                                                  review's start, nothing else
//   { mode: 'stop_review' }                        undo that, before finishing
//   { mode: 'finish', confirm_name: '<name>' }     Finish closing
//   anything else (no body, a typo, 'close')       the dry run of Finish
//                                                  closing: reads, writes nothing
//
// The steps live in lib/location-close; this route only proves who is asking.

import { NextResponse } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase-server'
import { supabaseService } from '@/lib/supabase-service'
import { finishLocationClose, startLocationReview, stopLocationReview } from '@/lib/location-close'
import { liveCloseDeps } from '@/lib/location-close-deps'

export const runtime = 'nodejs'
export const maxDuration = 300

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const id = params.id
  if (!UUID_RE.test(id)) return NextResponse.json({ error: 'invalid_location_id' }, { status: 400 })

  const supabase = await createServerSupabaseClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const { data: caller } = await supabase.from('hub_users').select('id, role').eq('id', user.id).single()
  if (!caller) return NextResponse.json({ error: 'forbidden' }, { status: 403 })

  let body: any = {}
  try { body = await req.json() } catch { body = {} }
  const actor = { hubUserId: caller.id, role: caller.role }

  try {
    if (body?.mode === 'start_review') {
      const out = await startLocationReview(supabaseService, { locationId: id, actor })
      return NextResponse.json(out.body, { status: out.status })
    }
    if (body?.mode === 'stop_review') {
      const out = await stopLocationReview(supabaseService, { locationId: id, actor })
      return NextResponse.json(out.body, { status: out.status })
    }
    const out = await finishLocationClose(
      supabaseService,
      { locationId: id, actor, confirmName: body?.confirm_name, dryRun: body?.mode !== 'finish' },
      liveCloseDeps,
    )
    return NextResponse.json(out.body, { status: out.status })
  } catch (err: any) {
    console.error('[location-close] threw', err)
    return NextResponse.json({ error: 'close_threw', detail: err?.message || String(err) }, { status: 500 })
  }
}

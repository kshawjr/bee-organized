// app/api/mailchimp/waiting/route.ts
//
// FL-137/135 fix 1 (2026-11-28): the Mailchimp screen's "Waiting to go to
// Mailchimp" list — people an owner chose to send who Bee Hub couldn't send
// yet, why, and the day it stops trying (30 days after the choice); plus
// anyone it gave up on in the last 30 days (lib/mailchimp-waiting.ts).
//
//   GET — reads only. Nothing is sent to Mailchimp, nothing is written.
//
// Same resolveMailchimpTarget gate as every other Mailchimp route.

import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase-server'
import { resolveMailchimpTarget, targetFailureResponse } from '@/lib/mailchimp-oauth-guard'
import { listWaiting } from '@/lib/mailchimp-waiting'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const supabase = await createServerSupabaseClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const t = await resolveMailchimpTarget(supabase, user.id, new URL(request.url).searchParams.get('location_id'))
  if (!t.ok) {
    const fail = targetFailureResponse(t.reason)
    return NextResponse.json({ error: fail.error }, { status: fail.status })
  }
  const r = await listWaiting(t.locationUuid)
  if (!r.ok) return NextResponse.json({ error: 'read_failed', words: 'Who is waiting to go to Mailchimp couldn’t be read. Please try again.' }, { status: 500 })
  return NextResponse.json({ people: r.people })
}

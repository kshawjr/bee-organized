// app/api/leads/[id]/mailchimp-icon/route.ts
//
// POST /api/leads/:id/mailchimp-icon — the Mailchimp icon on a person
// (Kevin, 2026-11-28 night). Body: { out: boolean, how?: 'icon' | 'closed_lost' | 'nurturing_add' }
//   out: true   grey it: out of Mailchimp (archived there, reversible)
//   out: false  light it: put them back, behind every lock
// Mailchimp only: Nurturing never reads this (lib/mailchimp-icon.ts).
//
// Auth: a logged-in hub user; owners only at their own location (someone
// else's person is simply not found); read-only users and paused locations
// are refused before any write.

import { NextResponse } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase-server'
import { supabaseService } from '@/lib/supabase-service'
import { isAdmin } from '@/lib/auth'
import { readOnlyWriteBlock } from '@/lib/read-only-access'
import { greyIcon, lightIcon, ICON_HOWS, type IconHow } from '@/lib/mailchimp-icon'

export const runtime = 'nodejs'
export const maxDuration = 60

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createServerSupabaseClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const { data: hubUser } = await supabase.from('hub_users').select('id, role, location_id').eq('id', user.id).single()
  if (!hubUser) return NextResponse.json({ error: 'no_hub_user_profile' }, { status: 403 })

  let body: any = {}
  try { body = await req.json() } catch { /* empty */ }
  if (typeof body?.out !== 'boolean') return NextResponse.json({ error: 'bad_request' }, { status: 400 })
  const how: IconHow = (ICON_HOWS as readonly string[]).includes(body?.how) ? body.how : 'icon'

  const { data: lead } = await supabaseService.from('leads').select('id, location_uuid').eq('id', id).maybeSingle()
  if (!lead || (!isAdmin(hubUser.role) && hubUser.location_id !== lead.location_uuid)) {
    return NextResponse.json({ error: 'lead_not_found' }, { status: 404 })
  }
  const roBlock = await readOnlyWriteBlock(hubUser, lead.location_uuid)
  if (roBlock) return roBlock

  if (body.out) {
    const r = await greyIcon(id, how, hubUser.id)
    if (!r.ok) return NextResponse.json({ error: r.error, words: 'That didn’t save. Nothing was changed. Try again.' }, { status: r.error === 'not_found' ? 404 : 500 })
    return NextResponse.json({ ok: true, out: true, archived: r.archived, mailchimp: r.mailchimp })
  }
  const r = await lightIcon(id)
  if (!r.ok) return NextResponse.json({ error: r.error, words: 'That didn’t save. Nothing was changed. Try again.' }, { status: r.error === 'not_found' ? 404 : 500 })
  return NextResponse.json({ ok: true, out: false, mailchimp: r.mailchimp })
}

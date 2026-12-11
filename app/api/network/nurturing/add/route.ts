// app/api/network/nurturing/add/route.ts
//
// POST /api/network/nurturing/add — the Nurturing tab's Add (FL-135; Kevin,
// 2026-11-28 night: no Mailchimp tick box). Body:
//   { location_id, first_name, last_name, email, phone,
//     mailchimp_out: boolean (the Mailchimp icon greyed on the Add),
//     send_welcome: boolean (Bee Hub's own greeting, unticked by default) }
// A new person with nothing in play is Nurturing by the rule itself. Not an
// enquiry: no Inbox item, no auto-close, no lead alert, no drip, nothing to
// Jobber (lib/network/nurturing-add.ts). Nothing is sent to Mailchimp from
// here: the hourly adds send them unless the icon was greyed.
// Same gate as every Nurturing route (lib/network/access.ts).

import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase-server'
import { supabaseService } from '@/lib/supabase-service'
import { loadCaller } from '@/lib/crm'
import { callerMaySeeNewNetwork } from '@/lib/network/access'
import { readOnlyWriteBlock } from '@/lib/read-only-access'
import { networkWriteVerdict, READ_ONLY_ANSWER } from '@/lib/network/route-access'
import { nurtureLocation, clearNurtureCache } from '@/lib/network/nurturing-read'
import { planAdd, newNurtureRow, findSamePerson } from '@/lib/network/nurturing-add'
import { scheduleWelcomeEmail } from '@/lib/welcome-email'

export const runtime = 'nodejs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const WORDS: Record<string, string> = {
  name_required: 'Add a first or last name.',
  contact_required: 'Add an email or a phone number.',
  bad_email: 'That email address doesn’t look right.',
}

export async function POST(request: NextRequest) {
  const supabase = await createServerSupabaseClient()
  const caller = await loadCaller(supabase)
  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  if (!(await callerMaySeeNewNetwork(caller, supabaseService))) return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  let body: any
  try { body = await request.json() } catch { return NextResponse.json({ error: 'invalid_json_body' }, { status: 400 }) }
  if (!UUID.test(String(body?.location_id || ''))) return NextResponse.json({ error: 'location_id must be one location id' }, { status: 400 })
  const may = networkWriteVerdict(caller, body.location_id)
  if (may === 'not_found') return NextResponse.json({ error: 'location_not_found' }, { status: 404 })
  if (may === 'read_only') return NextResponse.json(READ_ONLY_ANSWER, { status: 403 })
  const blocked = await readOnlyWriteBlock({ role: caller.role }, body.location_id)
  if (blocked) return blocked
  const loc = await nurtureLocation(supabaseService, body.location_id)
  if (!loc) return NextResponse.json({ error: 'location_not_found' }, { status: 404 })

  const nowIso = new Date().toISOString()
  const plan = planAdd({ firstName: body?.first_name, lastName: body?.last_name, email: body?.email, phone: body?.phone, mailchimpOut: body?.mailchimp_out === true, sendWelcome: body?.send_welcome === true }, loc)
  if (!plan.ok) return NextResponse.json({ error: plan.error, words: WORDS[plan.error] }, { status: 400 })
  const same = await findSamePerson(supabaseService, loc, plan)
  if (same) return NextResponse.json({ error: 'already_here', person: same, words: `${same.name} is already in Bee Hub here, with this email or phone.` }, { status: 409 })

  const { data: made, error } = await supabaseService.from('leads').insert(newNurtureRow(plan, loc, caller.userId, nowIso)).select('id').single()
  if (error || !made) return NextResponse.json({ error: 'not_saved', detail: error?.message }, { status: 500 })
  await supabaseService.from('touchpoints').insert({
    lead_id: made.id, location_uuid: loc.id, kind: 'system', label: 'Added to Nurturing', user_id: caller.userId, occurred_at: nowIso,
  })
  const welcome = plan.welcome ? await scheduleWelcomeEmail(made.id, { import_source: 'nurturing_add', paid_amount: 0 }) : null
  clearNurtureCache()
  return NextResponse.json({ ok: true, id: made.id, welcome }, { status: 201 })
}

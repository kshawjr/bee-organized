// app/api/mailchimp/webhook/route.ts
//
// FL-131: the address Mailchimp calls when someone joins a location's list
// (set up only on Test Location's list, by scripts/mailchimp-webhook-setup.mts,
// on Kevin's go). ?l=<location id>&k=<key> — the key is derived from that
// location's own connection (lib/mailchimp-webhook-key.ts).
//
//   GET  — Mailchimp checks the address answers when the notification is set
//          up. 200 only with a good key.
//   POST — Mailchimp's message (form-encoded), for this location's own list:
//          · "subscribe": the ongoing sync reads everything again from
//            Mailchimp itself, for the whole location, as the hourly sweep does.
//          · "unsubscribe" / "cleaned" (FL-136, Kevin 2026-12-10): Bee Hub asks
//            Mailchimp for THAT address's status and acts on the answer only
//            (lib/mailchimp-said-no.ts): unsubscribed → the no-marketing list
//            (and its partners); cleaned → the refused list; archived or
//            anything else → nothing. What the message itself says is never
//            trusted, so Bee Hub's own archive (the grey icon) is never read
//            back as an unsubscribe.
//          A message that cannot be finished answers 500, so Mailchimp tries
//          again; the 15-minute catch-up is there either way.
//
// Anything else — a location not open before roll-out, a bad key, another
// list — is turned away without saying which.

import { NextRequest, NextResponse } from 'next/server'
import { supabaseService } from '@/lib/supabase-service'
import { mailchimpOpenFor } from '@/lib/mailchimp-rollout'
import { mailchimpWebhookKeyMatches } from '@/lib/mailchimp-webhook-key'
import { runOngoing } from '@/lib/mailchimp-ongoing'
import { checkOneAddress, saidNoLocation } from '@/lib/mailchimp-said-no'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const NOPE = () => NextResponse.json({ error: 'not_found' }, { status: 404 })

async function allowed(req: NextRequest): Promise<{ id: string; listId: string } | null> {
  const id = req.nextUrl.searchParams.get('l') || ''
  const key = req.nextUrl.searchParams.get('k') || ''
  if (!mailchimpOpenFor(id)) return null
  const { data: loc, error } = await supabaseService.from('locations')
    .select('id, mailchimp_connected, mailchimp_access_token, mailchimp_list_id').eq('id', id).maybeSingle()
  if (error || !loc || !loc.mailchimp_connected || !loc.mailchimp_list_id) return null
  if (!mailchimpWebhookKeyMatches(key, loc.mailchimp_access_token, id)) return null
  return { id, listId: loc.mailchimp_list_id }
}

export async function GET(req: NextRequest) {
  return (await allowed(req)) ? NextResponse.json({ ok: true }) : NOPE()
}

export async function POST(req: NextRequest) {
  const who = await allowed(req)
  if (!who) return NOPE()
  let type = '', listId = '', email = ''
  try {
    const form = await req.formData()
    type = String(form.get('type') || '')
    listId = String(form.get('data[list_id]') || '')
    email = String(form.get('data[email]') || '')
  } catch { return NextResponse.json({ ok: true, ignored: 'unreadable' }) }
  if (type !== 'subscribe' && type !== 'unsubscribe' && type !== 'cleaned') return NextResponse.json({ ok: true, ignored: type || 'no_type' })
  if (listId !== who.listId) return NextResponse.json({ ok: true, ignored: 'other_list' })

  if (type === 'unsubscribe' || type === 'cleaned') {
    const loc = await saidNoLocation(supabaseService, who.id)
    if (!loc) return NextResponse.json({ ok: false, reason: 'not_connected' }, { status: 500 })
    const r = await checkOneAddress(loc, email)
    console.log('[mailchimp-webhook]', JSON.stringify({ type, status: r.status, outcome: r.outcome }))
    if (r.outcome === 'unreadable' || r.outcome === 'not_saved') return NextResponse.json({ ok: false, reason: r.outcome }, { status: 500 })
    return NextResponse.json({ ok: true, outcome: r.outcome })
  }

  const r = await runOngoing(who.id, { trigger: 'webhook' })
  if (!r.ok) {
    if (r.reason === 'setup_not_finished') return NextResponse.json({ ok: true, ignored: 'setup_not_finished' })
    console.error('[mailchimp-webhook] run failed', { reason: r.reason })
    return NextResponse.json({ ok: false, reason: r.reason }, { status: 500 })
  }
  return NextResponse.json({ ok: true, created: r.created, greeted: r.greeted })
}

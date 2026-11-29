// lib/network/nurturing-add.ts
// ─────────────────────────────────────────────────────────────
// THE NURTURING TAB'S ADD (FL-135; Kevin, 2026-11-28 night: no Mailchimp
// tick box). A new person with nothing in play IS Nurturing — the rule
// (lib/network/nurturing.ts) says so on its own; nothing is stored to put
// them there (leads.nurture_choice is dead and never written).
//
// Mailchimp: they are past the Inbox, so the hourly adds send them, like
// anyone else — unless the owner greyed the Mailchimp icon on the Add
// (leads.mailchimp_choice 'out', how 'nurturing_add').
// "Send the welcome email" stays a box (Bee Hub's own greeting, not
// Mailchimp), unticked: nothing is scheduled unless it is ticked.
//
// NOT AN ENQUIRY. The record's import_source is 'nurturing_add', so it never
// lands in the Inbox, never shows as New, and the 35-day auto-close never sees
// it (both read 'manual' only, lib/enquiry-exit.ts). No lead alert, no team
// chat post, no drip, nothing to Jobber: this file calls none of them.
//
// SAME PERSON TWICE. Someone already at this location with the same email or
// phone is not made again: the screen is told who.
// ─────────────────────────────────────────────────────────────

import { phoneForWrite, phoneKey } from '../phone'
import { emailKey } from '../mailchimp-rules'
import { mailchimpOpenFor } from '../mailchimp-rollout'

/** Not 'manual', so never an enquiry: never in the Inbox, never auto-closed. */
export const NURTURING_ADD_SOURCE = 'nurturing_add'

export type AddInput = {
  firstName?: unknown; lastName?: unknown; email?: unknown; phone?: unknown
  mailchimpOut?: unknown; sendWelcome?: unknown
}
export type AddLocation = { id: string; slug: string }

const text = (v: unknown, max = 120) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

export type AddPlan =
  | { ok: false; error: 'name_required' | 'contact_required' | 'bad_email' }
  | { ok: true; first: string; last: string; email: string | null; phone: string | null; phoneNote: string | null; mailchimpOut: boolean; welcome: boolean }

/** What was typed, checked. Pure. */
export function planAdd(input: AddInput, loc: AddLocation): AddPlan {
  const first = text(input.firstName), last = text(input.lastName)
  if (!first && !last) return { ok: false, error: 'name_required' }
  const rawEmail = text(input.email, 320)
  const email = rawEmail ? emailKey(rawEmail) && rawEmail : null
  if (rawEmail && !email) return { ok: false, error: 'bad_email' }
  const p = phoneForWrite(text(input.phone, 60))
  if (!email && !p.value) return { ok: false, error: 'contact_required' }
  return {
    ok: true, first, last, email: email || null, phone: p.value, phoneNote: p.note,
    // The grey icon only counts where Mailchimp is open (elsewhere it is not shown).
    mailchimpOut: input.mailchimpOut === true && mailchimpOpenFor(loc.id),
    welcome: input.sendWelcome === true && !!email,
  }
}

/** The new record. Pure. A greyed icon is saved in the same write as the person. */
export function newNurtureRow(plan: Extract<AddPlan, { ok: true }>, loc: AddLocation, by: string, nowIso: string): Record<string, unknown> {
  const row: Record<string, unknown> = {
    location_id: loc.slug, location_uuid: loc.id,
    name: [plan.first, plan.last].filter(Boolean).join(' '),
    first_name: plan.first || null, last_name: plan.last || null,
    email: plan.email, phone: plan.phone,
    import_source: NURTURING_ADD_SOURCE,
    source: 'Added to Nurturing',
    created_at: nowIso,
  }
  if (plan.phoneNote) row.notes = `Phone as typed: ${plan.phoneNote}`
  if (plan.mailchimpOut) Object.assign(row, { mailchimp_choice: 'out', mailchimp_choice_at: nowIso, mailchimp_choice_how: 'nurturing_add', mailchimp_choice_by: by })
  return row
}

/** Someone already at this location with this email or phone (live records only). */
export async function findSamePerson(db: any, loc: AddLocation, plan: Extract<AddPlan, { ok: true }>): Promise<{ id: string; name: string } | null> {
  const checks: Array<() => any> = []
  if (plan.email) checks.push(() => db.from('leads').select('id, name, email').eq('location_uuid', loc.id).is('archived_at', null).not('is_junk', 'is', true).ilike('email', plan.email!.replace(/[%_\\]/g, (c) => `\\${c}`)).limit(1))
  const pk = plan.phone ? phoneKey(plan.phone) : ''
  if (pk.length >= 7) checks.push(() => db.from('leads').select('id, name, email').eq('location_uuid', loc.id).is('archived_at', null).not('is_junk', 'is', true).eq('phone_normalized', pk).limit(1))
  for (const run of checks) {
    const { data, error } = await run()
    if (error) throw new Error(`duplicate check: ${error.message}`)
    if (data && data[0]) return { id: data[0].id, name: data[0].name || data[0].email || 'Someone' }
  }
  return null
}

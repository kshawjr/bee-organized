// lib/location-close-batch.ts
// ─────────────────────────────────────────────────────────────
// THE REVIEW'S TWO ACTIONS on a closing location (FL-282, Kevin 8 Dec 2026):
//   · MOVE a ticked batch of review-list people to ONE location
//   · CLOSE their cards (Closed Lost, reason "Location closed") — they stay
//     with the closing location as history
// Corporate and admins only (super_admin, admin), and only while the review
// is open (Close location pressed, Finish closing not yet).
//
// WHY THIS IS A NEW KIND OF MOVE. lib/lead-transfer refuses any lead with a
// card (has_engagement) or anything in Jobber (in_jobber), and every person on
// the review list has both. Those refusals protect two things, and for a
// person whose open cards are ALL Request or Estimate neither is at risk:
//   · REVENUE. A Request or Estimate card carries no job and no invoice. The
//     money lives on jobs, invoices and Closed Won cards, and those are never
//     moved here: the person's closed cards, and every Jobber mirror row
//     (service_requests, quotes, assessments, jobs, invoices), stay at the
//     closing location as its history. So no report's revenue moves.
//   · JOBBER. The request or quote exists only in the departing owner's
//     Jobber account. It is left there, untouched; nothing here calls
//     Jobber. The moved person's link to that account (leads.jobber_*) is
//     cleared, and the old ids are written on the move's timeline row, so the
//     receiving owner starts clean: "Send to Jobber" creates the client and
//     request in THEIR account. Without the clear, Send to Jobber would try to
//     read the old account's client back from the new account.
//
// WHAT MOVES, per person (one person at a time, each re-checked first):
//   leads (both location columns, in one statement), their open Request /
//   Estimate cards, and their timeline (touchpoints, lead_notes,
//   lead_contacts — what lib/lead-transfer carries too). Assignees are
//   cleared: they work at the closing location.
//
// THE RE-CHECK (lib/location-close-review recheckPerson). The closing owner
// keeps access during the review, so each person is read fresh right before
// their writes, and the card write itself is guarded on "still open, still
// Request or Estimate, still here". A person whose card closed, or moved on
// to a live job, is SKIPPED: nothing written, not in the email, and the
// screen says why (skipWords).
//
// SENDS, per moved person:
//   · drips — the old location's drip is stopped; the receiving location's
//     starts from step 1 ONLY when it is active and staffed. The same rule as
//     an ordinary transfer (lib/lead-transfer).
//   · scheduled stage emails — cancelled (reason 'location_moved'). The only
//     ones still scheduled anywhere are the Closed Won 3- and 12-month
//     follow-ups (lib/stage-emails), and they read the lead's location AT
//     SEND TIME, so after a move they would go out signed by the receiving
//     owner, thanking the client for a job the departing owner did.
//   · ONE email per batch to the receiving location (lib/close-handover-email).
// ─────────────────────────────────────────────────────────────

import { recheckPerson, skipWords, MOVABLE_STAGES, type SkipReason } from '@/lib/location-close-review'
import type { HandoverPerson, HandoverResult } from '@/lib/close-handover-email'

export const BATCH_ROLES = ['super_admin', 'admin'] as const
export const BATCH_MAX = 300
export const CLOSE_REASON = 'Location closed'
export const MOVE_STAGE_CANCEL_REASON = 'location_moved'
export const MOVE_DRIP_STOP_REASON = 'location_moved'
// Same label as lib/enquiry-exit TRANSFER_IN_LABEL: the 35-day auto-close
// starts the receiving owner's clock from this row. Literal here so this file
// stays free of server imports; beta-location-close-batch pins they match.
export const MOVE_TOUCHPOINT_LABEL = 'Transferred in'

// The leads.jobber_* link to the departing owner's Jobber account.
export const JOBBER_LINK_COLUMNS = [
  'jobber_client_id',
  'jobber_property_id',
  'jobber_request_id',
  'jobber_assessment_id',
  'jobber_job_id',
  'jobber_quote_id',
  'jobber_invoice_id',
  'jobber_sync_status',
  'jobber_match_status',
  'jobber_synced_at',
] as const

export function canWorkReview(role: string | null | undefined): boolean {
  return (BATCH_ROLES as readonly string[]).includes(role ?? '')
}

type Db = { from: (table: string) => any }
type Loc = { id: string; name: string; location_id: string; lifecycle_status: string | null }

export type BatchDeps = {
  now?: () => string
  stopDrips: (leadId: string, reason: string) => Promise<void>
  cancelStageEmails: (leadId: string, reason: string) => Promise<void>
  cancelWelcome: (leadId: string, reason: string) => Promise<void>
  // Start the receiving location's drip and confirm a live row exists (the
  // same start-and-verify lib/lead-transfer does). Only called when the
  // receiving location is active and staffed.
  startDrip: (leadId: string, destId: string) => Promise<{ enrolled: boolean; reason?: string }>
  destinationStaffed: (destId: string) => Promise<boolean>
  broadcastMoved: (p: { leadId: string; fromLocationUuid: string; toLocationUuid: string }) => Promise<boolean>
  sendHandover: (args: { dest: Loc; from: Loc; people: HandoverPerson[]; baseUrl: string | null }) => Promise<HandoverResult>
}

export type Skipped = { id: string; name: string | null; reason: SkipReason; words: string }

export type BatchResult = {
  status: number
  body: {
    action: 'move' | 'close'
    done?: { id: string; name: string | null }[]
    skipped?: Skipped[]
    email?: HandoverResult | null
    drips_started?: number
    warnings?: string[]
    error?: string
    detail?: string
  }
}

function jobberWords(lead: any): string {
  const parts: string[] = []
  if (lead.jobber_client_id) parts.push(`client ${lead.jobber_client_id}`)
  if (lead.jobber_request_id) parts.push(`request ${lead.jobber_request_id}`)
  if (lead.jobber_quote_id) parts.push(`quote ${lead.jobber_quote_id}`)
  if (lead.jobber_assessment_id) parts.push(`assessment ${lead.jobber_assessment_id}`)
  return parts.join(', ')
}

async function readLoc(db: Db, id: string): Promise<(Loc & { close_record: any }) | null> {
  const { data, error } = await db.from('locations').select('id, name, location_id, lifecycle_status, close_record').eq('id', id).maybeSingle()
  if (error) throw new Error(`location read failed: ${error.message}`)
  return data ?? null
}

function reviewOpen(loc: { lifecycle_status: string | null; close_record: any }): boolean {
  return loc.lifecycle_status !== 'closed' && !!loc.close_record?.review_started_at && !loc.close_record?.closed_at
}

function cleanIds(ids: unknown): string[] | null {
  if (!Array.isArray(ids)) return null
  const out = Array.from(new Set(ids.filter((x) => typeof x === 'string' && x.trim()).map((x) => (x as string).trim())))
  return out
}

// Shared gate for both actions. Returns the closing location or a refusal.
async function gate(db: Db, args: { locationId: string; role: string; leadIds: unknown }, action: 'move' | 'close') {
  if (!canWorkReview(args.role)) return { refuse: { status: 403, body: { action, error: 'forbidden_admin_only' } } as BatchResult }
  const ids = cleanIds(args.leadIds)
  if (!ids || ids.length === 0) return { refuse: { status: 400, body: { action, error: 'no_people_ticked' } } as BatchResult }
  if (ids.length > BATCH_MAX) return { refuse: { status: 400, body: { action, error: 'too_many', detail: `At most ${BATCH_MAX} at a time.` } } as BatchResult }
  const loc = await readLoc(db, args.locationId)
  if (!loc) return { refuse: { status: 404, body: { action, error: 'location_not_found' } } as BatchResult }
  if (!reviewOpen(loc)) return { refuse: { status: 409, body: { action, error: 'review_not_open', detail: 'Press Close location first. After Finish closing, nobody can be moved.' } } as BatchResult }
  return { loc, ids }
}

// ── MOVE ──────────────────────────────────────────────────────

export async function moveReviewBatch(
  db: Db,
  args: { locationId: string; destinationId: unknown; leadIds: unknown; actor: { hubUserId: string; role: string }; baseUrl?: string | null },
  deps: BatchDeps,
): Promise<BatchResult> {
  const g = await gate(db, { locationId: args.locationId, role: args.actor.role, leadIds: args.leadIds }, 'move')
  if ('refuse' in g) return g.refuse!
  const { loc, ids } = g
  if (typeof args.destinationId !== 'string' || !args.destinationId) return { status: 400, body: { action: 'move', error: 'no_destination' } }
  const dest = await readLoc(db, args.destinationId)
  if (!dest) return { status: 404, body: { action: 'move', error: 'destination_not_found' } }
  if (dest.id === loc.id) return { status: 400, body: { action: 'move', error: 'destination_is_closing', detail: `${loc.name} is the location that is closing.` } }
  if (dest.lifecycle_status === 'closed') return { status: 400, body: { action: 'move', error: 'destination_closed' } }
  if (reviewOpen(dest)) return { status: 400, body: { action: 'move', error: 'destination_closing', detail: `${dest.name} is closing too.` } }

  const nowIso = (deps.now ?? (() => new Date().toISOString()))()
  const done: { id: string; name: string | null }[] = []
  const handover: HandoverPerson[] = []
  const skipped: Skipped[] = []
  const warnings: string[] = []
  const skip = (id: string, name: string | null, reason: SkipReason) => skipped.push({ id, name, reason, words: skipWords(reason, loc.name) })
  const staffed = dest.lifecycle_status === 'active' ? await deps.destinationStaffed(dest.id) : false
  let dripsStarted = 0

  for (const id of ids) {
    const check = await recheckPerson(db, loc, id)
    if (!check.ok) { skip(id, check.name, check.reason); continue }
    const lead = check.lead

    // 1. The cards — guarded on still open, still Request/Estimate, still here.
    const { data: movedCards, error: cardErr } = await db
      .from('engagements')
      .update({ location_uuid: dest.id, updated_at: nowIso })
      .in('id', check.cardIds)
      .eq('location_uuid', loc.id)
      .is('closed_at', null)
      .in('stage', MOVABLE_STAGES as string[])
      .select('id, stage')
    if (cardErr) { warnings.push(`${id}: card_move_failed: ${cardErr.message}`); skip(id, lead.name, 'changed_while_moving'); continue }
    const moved = ((movedCards || []) as any[])
    if (moved.length !== check.cardIds.length) {
      // Something changed between the read and the write: put back what moved.
      if (moved.length) await db.from('engagements').update({ location_uuid: loc.id }).in('id', moved.map((c) => c.id))
      skip(id, lead.name, moved.length === 0 ? 'no_open_card' : 'changed_while_moving')
      continue
    }

    // 2. The person — both location columns in ONE statement, the old
    //    Jobber link cleared, holds and assignee cleared. Guarded on still here.
    const patch: Record<string, any> = {
      location_id: dest.location_id,
      location_uuid: dest.id,
      assigned_to: null,
      inbox_dismissed_at: null,
      snoozed_until: null,
      updated_at: nowIso,
    }
    for (const c of JOBBER_LINK_COLUMNS) patch[c] = null
    const { data: movedLead, error: leadErr } = await db.from('leads').update(patch).eq('id', id).eq('location_uuid', loc.id).select('id')
    if (leadErr || !(movedLead || []).length) {
      await db.from('engagements').update({ location_uuid: loc.id }).in('id', moved.map((c) => c.id))
      if (leadErr) warnings.push(`${id}: lead_move_failed: ${leadErr.message}`)
      skip(id, lead.name, 'not_here')
      continue
    }

    // 3. Everything after the move is best effort: the person has moved.
    const stepWarn = (what: string, err: any) => warnings.push(`${lead.name || id}: ${what}: ${err?.message || err}`)
    try { await deps.stopDrips(id, MOVE_DRIP_STOP_REASON) } catch (e) { stepWarn('drip_stop_failed', e) }
    try { await deps.cancelStageEmails(id, MOVE_STAGE_CANCEL_REASON) } catch (e) { stepWarn('stage_email_cancel_failed', e) }
    {
      const { error } = await db.from('lead_assignees').delete().eq('lead_id', id)
      if (error) stepWarn('assignees_clear_failed', error)
      const { error: e2 } = await db.from('engagement_assignees').delete().in('engagement_id', check.cardIds)
      if (e2) stepWarn('card_assignees_clear_failed', e2)
    }
    for (const table of ['touchpoints', 'lead_notes', 'lead_contacts']) {
      const { error } = await db.from(table).update({ location_uuid: dest.id }).eq('lead_id', id)
      if (error) stepWarn(`${table}_carry_failed`, error)
    }
    {
      const jw = jobberWords(lead)
      const notes = `Moved from ${loc.name} to ${dest.name} when ${loc.name} closed.` +
        (jw ? ` Was in ${loc.name}'s Jobber as ${jw}; that record stays in ${loc.name}'s Jobber. Use Send to Jobber to add them to ${dest.name}'s.` : '')
      const { error } = await db.from('touchpoints').insert({
        lead_id: id,
        location_uuid: dest.id,
        kind: 'system',
        method: 'system',
        label: MOVE_TOUCHPOINT_LABEL,
        notes,
        status: 'done',
        occurred_at: nowIso,
        user_id: args.actor.hubUserId,
      })
      if (error) stepWarn('touchpoint_failed', error)
    }
    if (dest.lifecycle_status === 'active' && staffed) {
      try {
        const r = await deps.startDrip(id, dest.id)
        if (r.enrolled) dripsStarted++
        else warnings.push(`${lead.name || id}: drip_not_started: ${r.reason || 'unknown'}`)
      } catch (e) { stepWarn('drip_start_failed', e) }
    }
    try { await deps.broadcastMoved({ leadId: id, fromLocationUuid: loc.id, toLocationUuid: dest.id }) } catch { /* reload shows it */ }

    done.push({ id, name: lead.name ?? null })
    handover.push({
      id,
      name: lead.name ?? null,
      email: lead.email ?? null,
      phone: lead.phone ?? null,
      city: lead.city ?? null,
      state: lead.state ?? null,
      zip: lead.zip ?? null,
      stages: moved.map((c) => String(c.stage)),
    })
  }

  // ONE email for the batch, only when somebody actually moved.
  let email: HandoverResult | null = null
  if (handover.length) {
    try {
      email = await deps.sendHandover({ dest, from: loc, people: handover, baseUrl: args.baseUrl ?? null })
    } catch (e: any) {
      email = { sent: false, recipientCount: 0, error: e?.message || String(e) }
    }
  }

  return { status: 200, body: { action: 'move', done, skipped, email, drips_started: dripsStarted, warnings } }
}

// ── CLOSE ─────────────────────────────────────────────────────

export async function closeReviewBatch(
  db: Db,
  args: { locationId: string; leadIds: unknown; actor: { hubUserId: string; role: string } },
  deps: Pick<BatchDeps, 'now' | 'stopDrips' | 'cancelStageEmails' | 'cancelWelcome'>,
): Promise<BatchResult> {
  const g = await gate(db, { locationId: args.locationId, role: args.actor.role, leadIds: args.leadIds }, 'close')
  if ('refuse' in g) return g.refuse!
  const { loc, ids } = g
  const nowIso = (deps.now ?? (() => new Date().toISOString()))()
  const done: { id: string; name: string | null }[] = []
  const skipped: Skipped[] = []
  const warnings: string[] = []

  for (const id of ids) {
    const check = await recheckPerson(db, loc, id)
    if (!check.ok) { skipped.push({ id, name: check.name, reason: check.reason, words: skipWords(check.reason, loc.name) }); continue }
    const lead = check.lead
    const { data: closed, error } = await db
      .from('engagements')
      .update({
        stage: 'Closed Lost',
        stage_entered_at: nowIso,
        closed_at: nowIso,
        closed_reason: CLOSE_REASON,
        closed_note: `Closed when ${loc.name} closed.`,
        updated_at: nowIso,
      })
      .in('id', check.cardIds)
      .is('closed_at', null)
      .in('stage', MOVABLE_STAGES as string[])
      .select('id')
    if (error) { warnings.push(`${id}: close_failed: ${error.message}`); continue }
    const closedIds = ((closed || []) as any[]).map((c) => c.id)
    if (closedIds.length === 0) {
      skipped.push({ id, name: lead.name ?? null, reason: 'no_open_card', words: skipWords('no_open_card', loc.name) })
      continue
    }
    const { error: tpErr } = await db.from('touchpoints').insert({
      lead_id: id,
      location_uuid: loc.id,
      engagement_id: closedIds[0],
      kind: 'stage_change',
      label: `Closed Lost — ${CLOSE_REASON}`,
      user_id: args.actor.hubUserId,
      occurred_at: nowIso,
    })
    if (tpErr) warnings.push(`${lead.name || id}: touchpoint_failed: ${tpErr.message}`)
    for (const [what, fn] of [
      ['drip_stop_failed', () => deps.stopDrips(id, 'closed_lost')],
      ['stage_email_cancel_failed', () => deps.cancelStageEmails(id, 'closed_lost')],
      ['welcome_cancel_failed', () => deps.cancelWelcome(id, 'closed_lost')],
    ] as const) {
      try { await fn() } catch (e: any) { warnings.push(`${lead.name || id}: ${what}: ${e?.message || e}`) }
    }
    done.push({ id, name: lead.name ?? null })
  }
  return { status: 200, body: { action: 'close', done, skipped, warnings } }
}

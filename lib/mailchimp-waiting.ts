// lib/mailchimp-waiting.ts
// ─────────────────────────────────────────────────────────────
// THE HOURLY MAILCHIMP ADDS (Kevin, 2026-11-28 night). Mailchimp is anyone
// who has moved PAST THE INBOX; nobody is ticked in. Once an hour, for each
// location that may send (open before roll-out, connected, an audience,
// Kevin's switch on, AND the Mailchimp set-up finished — Kevin: "only at
// locations that have finished Mailchimp setup"), Bee Hub sends the people
// there who should be in Mailchimp and are not yet:
//
//   · past the Inbox (the live status, the same one the Inbox reads);
//   · an email, not in the Recycle Bin, not junk, not a duplicate;
//   · never said no to marketing; icon NOT greyed (mailchimp_choice 'out');
//   · never sent, or held up and still inside their 30 days (the retry).
//
// Each one goes through addOneLeadToMailchimp (lib/mailchimp-sync.ts), so
// every lock runs again at that moment, including "already in Mailchimp in
// any state — left exactly as they are" (an unsubscribed person is never
// added back).
//
// THE RETRY (the limit Kevin approved, lib/mailchimp-wait-rules.ts):
//   · STOPS AT ONCE for a reason that cannot clear up (marked not_sent).
//   · KEEPS TRYING for one that can, every hour, 30 days from the first time
//     they were held up; then gave_up, the reason kept.
//   · ONE JOURNEY CHECK PER LOCATION PER HOUR: while a journey is live,
//     everyone due here waits, and Mailchimp is asked nothing else.
//   · A reason that is about the location, not the person (set-up not
//     finished, sending off…), marks nothing: they go once it is ready.
//
// No new column. The mark is in leads.mailchimp_status / mailchimp_sync_error:
//     waiting / waiting_restore   'waiting: <reason> since <ISO>'
//     not_sent                    'not_sent: <reason>'
//     gave_up / gave_up_restore   'gave_up: <reason> since <ISO>'
// (_restore: Bee Hub archived them when their icon was greyed, and is putting
// them back — lib/mailchimp-member-archive.ts.) Nothing here emails anyone.
// ─────────────────────────────────────────────────────────────

import { supabaseService } from './supabase-service'
import { addOneLeadToMailchimp, liveClientStatuses, ADD_ONE_WORDS, type AddOneOutcome, type AddOneResult } from './mailchimp-sync'
import { readFlows } from './mailchimp-flows'
import { mailchimpOpenFor } from './mailchimp-rollout'
import { DUPLICATE_REASONS } from './network/nurturing'
import { BEE_HUB_ARCHIVED } from './mailchimp-member-archive'
import { WAIT_DAYS, KEEPS_TRYING_OUTCOMES, STOPS_AT_ONCE_OUTCOMES, NOT_HELD_OUTCOMES, willKeepTrying } from './mailchimp-wait-rules'

export { WAIT_DAYS, willKeepTrying }
const DAY_MS = 24 * 60 * 60 * 1000
/** At most this many people tried per location per hour (longest-known first). */
export const RETRY_BATCH = 50
/** How many people are looked at per hour to find those 50 (Inbox people are passed over). */
export const LOOK_WINDOW = 400

export const KEEPS_TRYING: ReadonlySet<AddOneOutcome> = new Set<AddOneOutcome>(KEEPS_TRYING_OUTCOMES)
export const STOPS_AT_ONCE: ReadonlySet<AddOneOutcome> = new Set<AddOneOutcome>(STOPS_AT_ONCE_OUTCOMES)
export const NOT_HELD: ReadonlySet<AddOneOutcome> = new Set<AddOneOutcome>(NOT_HELD_OUTCOMES)

/** leads.mailchimp_status values that are still to be tried. */
export const STILL_TO_SEND = ['waiting', 'waiting_restore', 'archived_by_bee_hub'] as const

export type WaitStatus = 'waiting' | 'waiting_restore' | 'not_sent' | 'gave_up' | 'gave_up_restore'
export type WaitMark = { mailchimp_status: WaitStatus; mailchimp_sync_error: string }
type Prev = { mailchimp_status?: string | null; mailchimp_sync_error?: string | null }

const MARK_RE = /^(waiting|not_sent|gave_up): ([a-z_]+)(?: since (\S+))?/

/** The reason out of a mark ('waiting: signup_flows_live since …' → 'signup_flows_live'). */
export function reasonOf(syncError: string | null | undefined): AddOneOutcome | null {
  const m = MARK_RE.exec(String(syncError || ''))
  return m && m[2] in ADD_ONE_WORDS ? (m[2] as AddOneOutcome) : null
}
/** When they were first held up (the 30 days run from here). */
export function heldSince(syncError: string | null | undefined): string | null {
  const m = MARK_RE.exec(String(syncError || ''))
  return m && m[3] && Number.isFinite(Date.parse(m[3])) ? m[3] : null
}
/** The day Bee Hub stops trying: 30 days after they were first held up. */
export function giveUpAt(since: string | null | undefined): Date | null {
  const t = since ? Date.parse(since) : NaN
  return Number.isFinite(t) ? new Date(t + WAIT_DAYS * DAY_MS) : null
}

const restoring = (prev: Prev) => BEE_HUB_ARCHIVED.has(String(prev.mailchimp_status || ''))

/** A "keep trying" reason: waiting, or given up once 30 days have passed. */
function holdMark(reason: AddOneOutcome, prev: Prev, now: number): WaitMark {
  const since = (/^(waiting|waiting_restore)$/.test(String(prev.mailchimp_status || '')) && heldSince(prev.mailchimp_sync_error)) || new Date(now).toISOString()
  const end = giveUpAt(since)!
  const r = restoring(prev)
  if (now >= end.getTime()) return { mailchimp_status: r ? 'gave_up_restore' : 'gave_up', mailchimp_sync_error: `gave_up: ${reason} since ${since}` }
  return { mailchimp_status: r ? 'waiting_restore' : 'waiting', mailchimp_sync_error: `waiting: ${reason} since ${since}` }
}

/** What a try's answer leaves on the record. Null: nothing to write (sent, or not held). */
export function markFor(outcome: AddOneOutcome, prev: Prev, now: number): WaitMark | null {
  if (outcome === 'added' || outcome === 'already_there') return null
  if (NOT_HELD.has(outcome)) return null
  if (STOPS_AT_ONCE.has(outcome)) return { mailchimp_status: 'not_sent', mailchimp_sync_error: `not_sent: ${outcome}` }
  return holdMark(outcome, prev, now)
}

type Deps = Parameters<typeof addOneLeadToMailchimp>[1] & {
  addOneImpl?: typeof addOneLeadToMailchimp
  statusesImpl?: typeof liveClientStatuses
}

async function writeMark(db: any, id: string, mark: WaitMark, now: number) {
  const { error } = await db.from('leads').update({ mailchimp_status: mark.mailchimp_status, mailchimp_sync_error: mark.mailchimp_sync_error, updated_at: new Date(now).toISOString() }).eq('id', id)
  if (error) console.error('[mailchimp-waiting] mark not saved', { status: mark.mailchimp_status, error: error.message })
}

/** Record what one try left (after the icon's put-back, and in the hourly run). */
export async function recordTry(leadId: string, result: AddOneResult | null, deps: { db?: any; now?: () => number; prev?: Prev } = {}): Promise<WaitMark | null> {
  if (!result) return null
  const db = deps.db || supabaseService
  const now = (deps.now || Date.now)()
  let prev = deps.prev
  if (!prev) {
    const { data } = await db.from('leads').select('mailchimp_status, mailchimp_sync_error').eq('id', leadId).maybeSingle()
    prev = data || {}
  }
  const mark = markFor(result.outcome, prev!, now)
  if (mark) await writeMark(db, leadId, mark, now)
  return mark
}

export type RunReport =
  | { ok: true; looked: number; tried: number; sent: number; waiting: number; stopped: number; gaveUp: number; passedOver: number; journeyCheck: 'clear' | 'live' | 'unreadable' | 'not_asked' }
  | { ok: false; reason: 'not_open' | 'not_ready' | 'read_failed' }

/** Can this location send at all? The same five checks the add makes, plus the set-up. */
export function locationReady(loc: any): boolean {
  return !!(loc && loc.mailchimp_connected && loc.mailchimp_access_token && loc.mailchimp_server_prefix && loc.mailchimp_list_id && loc.mailchimp_sync_live && loc.mailchimp_first_sync_at)
}

/** Who to look at this hour, at one location (before the Inbox and duplicate checks). */
export function candidateQuery(db: any, locationUuid: string) {
  return db.from('leads')
    .select('id, created_at, mailchimp_status, mailchimp_sync_error, mailchimp_choice')
    .eq('location_uuid', locationUuid)
    .is('archived_at', null).not('is_junk', 'is', true)
    .not('email', 'is', null).neq('email', '')
    .not('marketing_opt_out', 'is', true).is('marketing_unsubscribed_at', null)
    .or('mailchimp_choice.is.null,mailchimp_choice.neq.out')
    .or(`mailchimp_status.is.null,mailchimp_status.in.(${STILL_TO_SEND.join(',')})`)
    .order('created_at', { ascending: true })
    .limit(LOOK_WINDOW)
}

/** The hourly run for one location. */
export async function runMailchimpAdds(locationUuid: string, deps: Deps = {}): Promise<RunReport> {
  const db = deps.db || supabaseService
  const now = (deps.now || Date.now)()
  const addOne = deps.addOneImpl || addOneLeadToMailchimp
  const statusesOf = deps.statusesImpl || liveClientStatuses
  const flowsOf = deps.readFlowsImpl || readFlows
  if (!mailchimpOpenFor(locationUuid)) return { ok: false, reason: 'not_open' }

  const { data: loc, error: locErr } = await db.from('locations')
    .select('mailchimp_connected, mailchimp_access_token, mailchimp_server_prefix, mailchimp_list_id, mailchimp_sync_live, mailchimp_first_sync_at')
    .eq('id', locationUuid).maybeSingle()
  if (locErr) return { ok: false, reason: 'read_failed' }
  // Not ready (set-up not finished, sending off…): nobody is sent, nobody is marked.
  if (!locationReady(loc)) return { ok: false, reason: 'not_ready' }

  const { data: people, error } = await candidateQuery(db, locationUuid)
  if (error) return { ok: false, reason: 'read_failed' }
  const report = { ok: true as const, looked: (people || []).length, tried: 0, sent: 0, waiting: 0, stopped: 0, gaveUp: 0, passedOver: 0, journeyCheck: 'not_asked' as 'clear' | 'live' | 'unreadable' | 'not_asked' }
  if (!people?.length) return report

  // Past the Inbox only; never a duplicate or junk lead (their latest closed card).
  const ids = people.map((p: any) => p.id)
  const status = await statusesOf(db, ids, now)
  const lastReason = new Map<string, { at: string; reason: string | null }>()
  for (let i = 0; i < ids.length; i += 200) {
    const { data: cards, error: cErr } = await db.from('engagements').select('client_id, closed_reason, closed_at').in('client_id', ids.slice(i, i + 200)).not('closed_at', 'is', null)
    if (cErr) return { ok: false, reason: 'read_failed' }
    for (const c of cards || []) {
      const was = lastReason.get(c.client_id)
      if (!was || c.closed_at > was.at) lastReason.set(c.client_id, { at: c.closed_at, reason: c.closed_reason ?? null })
    }
  }
  const eligible = people.filter((p: any) => {
    const st = status[p.id]
    const r = lastReason.get(p.id)?.reason
    const ok = !!st && st !== 'New' && st !== 'Attempting' && !(r && DUPLICATE_REASONS.includes(r))
    if (!ok) report.passedOver++
    return ok
  }).slice(0, RETRY_BATCH)
  if (!eligible.length) return report

  // Past 30 days of waiting: given up, the last reason kept. Not tried again.
  const due: any[] = []
  for (const p of eligible) {
    const since = /^(waiting|waiting_restore)$/.test(String(p.mailchimp_status || '')) ? heldSince(p.mailchimp_sync_error) : null
    const end = giveUpAt(since)
    if (end && now >= end.getTime()) {
      await writeMark(db, p.id, holdMark(reasonOf(p.mailchimp_sync_error) || 'mailchimp_unreadable', p, now), now)
      report.gaveUp++
    } else due.push(p)
  }
  if (!due.length) return report

  // THE ONE journey check for this location, this hour.
  const flows = await flowsOf({ token: loc.mailchimp_access_token, serverPrefix: loc.mailchimp_server_prefix, listId: loc.mailchimp_list_id, fetchImpl: deps.fetchImpl, sleep: deps.sleep })
  const blocked: AddOneOutcome | null = !flows.ok ? 'mailchimp_unreadable' : flows.mustPause.length ? 'signup_flows_live' : null
  report.journeyCheck = !flows.ok ? 'unreadable' : blocked ? 'live' : 'clear'
  if (blocked) {
    // Everyone here waits; nobody is tried, Mailchimp is asked nothing more.
    for (const p of due) {
      const m = holdMark(blocked, p, now)
      await writeMark(db, p.id, m, now)
      if (m.mailchimp_status.startsWith('gave_up')) report.gaveUp++; else report.waiting++
    }
    return report
  }

  for (const p of due) {
    report.tried++
    const r = await addOne(p.id, deps)
    const mark = await recordTry(p.id, r, { db, now: () => now, prev: p })
    if (r.outcome === 'added' || r.outcome === 'already_there') report.sent++
    else if (!mark) report.passedOver++
    else if (mark.mailchimp_status.startsWith('waiting')) report.waiting++
    else if (mark.mailchimp_status.startsWith('gave_up')) report.gaveUp++
    else report.stopped++
  }
  return report
}

export type WaitingPerson = { id: string; name: string | null; email: string | null; state: 'waiting' | 'gave_up'; reason: AddOneOutcome | null; why: string; since: string | null; giveUpAt: string | null }

/** Why, in an owner's words (the add's own words, without "Not sent… :"). */
export function waitingWhy(reason: AddOneOutcome | null): string {
  if (!reason) return 'Mailchimp couldn’t take them yet.'
  const w = ADD_ONE_WORDS[reason].replace(/^Not sent to Mailchimp( yet)?:\s*/i, '')
  return w.charAt(0).toUpperCase() + w.slice(1)
}

/**
 * The Mailchimp screen's "Waiting to go to Mailchimp" list: everyone still
 * waiting, and anyone given up on in the last 30 days. Never the Recycle Bin,
 * never a greyed icon. Reads only.
 */
export async function listWaiting(locationUuid: string, deps: { db?: any; now?: () => number } = {}): Promise<{ ok: true; people: WaitingPerson[] } | { ok: false }> {
  const db = deps.db || supabaseService
  const now = (deps.now || Date.now)()
  const { data, error } = await db.from('leads')
    .select('id, name, email, is_junk, archived_at, mailchimp_choice, mailchimp_status, mailchimp_sync_error')
    .eq('location_uuid', locationUuid)
    .in('mailchimp_status', ['waiting', 'waiting_restore', 'gave_up', 'gave_up_restore'])
    .order('updated_at', { ascending: true }).limit(500)
  if (error) return { ok: false }
  const people: WaitingPerson[] = []
  for (const r of data || []) {
    if (r.is_junk === true || r.archived_at || r.mailchimp_choice === 'out') continue
    const since = heldSince(r.mailchimp_sync_error)
    const end = giveUpAt(since)
    const state = String(r.mailchimp_status).startsWith('gave_up') ? 'gave_up' : 'waiting'
    if (state === 'gave_up' && end && now - end.getTime() > WAIT_DAYS * DAY_MS) continue
    const reason = reasonOf(r.mailchimp_sync_error)
    people.push({ id: r.id, name: r.name ?? null, email: r.email ?? null, state, reason, why: waitingWhy(reason), since, giveUpAt: end ? end.toISOString() : null })
  }
  people.sort((a, b) => String(a.giveUpAt || '').localeCompare(String(b.giveUpAt || '')))
  return { ok: true, people }
}

// lib/mailchimp-waiting.ts
// ─────────────────────────────────────────────────────────────
// FL-137/135 fix 1 (Kevin, 2026-11-28): a refused "in" is no longer silent
// and is tried again — within a limit Kevin approved as written:
//
//   · STOPS AT ONCE for a reason that cannot clear up by itself: said no to
//     marketing, the Recycle Bin, no email, Mailchimp refused (or keeps
//     refusing) the address, nobody chose to send them.
//   · KEEPS TRYING only for a reason that can: a live journey, Mailchimp could
//     not be checked, sending switched off, set-up not finished. (Not in
//     Kevin's two lists, so put by the same test — can it clear up by itself?
//     — and named in the report: still a new enquiry, Mailchimp not connected
//     or no audience chosen, the no-marketing list unreadable, "something went
//     wrong".)
//   · ONE JOURNEY CHECK PER LOCATION PER HOUR, not one per person: while a
//     journey is live, everyone waiting at that location waits, and Mailchimp
//     is not asked anything else for them.
//   · GIVES UP 30 DAYS after the owner's choice, marked with the reason.
//
// Every try goes through addOneLeadToMailchimp (lib/mailchimp-sync.ts), so
// every lock is run again at that moment. No new column: the mark lives in
// the existing leads.mailchimp_status / mailchimp_sync_error:
//     waiting   'waiting: <reason>'   — will be tried again next hour
//     not_sent  'not_sent: <reason>'  — stopped at once, for good
//     gave_up   'gave_up: <reason>'   — 30 days passed; the last reason kept
// (A send writes 'subscribed' / 'already_in_mailchimp' as it always has.)
// Nothing here emails anyone.
// ─────────────────────────────────────────────────────────────

import { supabaseService } from './supabase-service'
import { addOneLeadToMailchimp, ADD_ONE_WORDS, type AddOneOutcome, type AddOneResult } from './mailchimp-sync'
import { readFlows } from './mailchimp-flows'
import { mailchimpOpenFor } from './mailchimp-rollout'
import { WAIT_DAYS, KEEPS_TRYING_OUTCOMES, STOPS_AT_ONCE_OUTCOMES, willKeepTrying } from './mailchimp-wait-rules'

export { WAIT_DAYS, willKeepTrying }
const DAY_MS = 24 * 60 * 60 * 1000
/** At most this many people tried per location per hour (oldest choice first). */
export const RETRY_BATCH = 50

/** Reasons that can clear up by themselves: tried again every hour, up to 30 days. */
export const KEEPS_TRYING: ReadonlySet<AddOneOutcome> = new Set<AddOneOutcome>(KEEPS_TRYING_OUTCOMES)
/** Reasons that cannot clear up by themselves: stop at once, never tried again. */
export const STOPS_AT_ONCE: ReadonlySet<AddOneOutcome> = new Set<AddOneOutcome>(STOPS_AT_ONCE_OUTCOMES)

export type WaitMark = { mailchimp_status: 'waiting' | 'not_sent' | 'gave_up'; mailchimp_sync_error: string }

/** The day Bee Hub stops trying: 30 days after the owner's choice. */
export function giveUpAt(choiceAt: string | null | undefined): Date | null {
  const t = choiceAt ? Date.parse(choiceAt) : NaN
  return Number.isFinite(t) ? new Date(t + WAIT_DAYS * DAY_MS) : null
}

/** What a try's answer leaves on the record. Null for a send (already written by the add). */
export function markFor(outcome: AddOneOutcome, choiceAt: string | null | undefined, now: number): WaitMark | null {
  if (outcome === 'added' || outcome === 'already_there') return null
  if (STOPS_AT_ONCE.has(outcome)) return { mailchimp_status: 'not_sent', mailchimp_sync_error: `not_sent: ${outcome}` }
  const end = giveUpAt(choiceAt)
  if (!end || now >= end.getTime()) return { mailchimp_status: 'gave_up', mailchimp_sync_error: `gave_up: ${outcome}` }
  return { mailchimp_status: 'waiting', mailchimp_sync_error: `waiting: ${outcome}` }
}

/** The reason out of a mark ('waiting: signup_flows_live' → 'signup_flows_live'). */
export function reasonOf(syncError: string | null | undefined): AddOneOutcome | null {
  const m = /^(?:waiting|not_sent|gave_up): ([a-z_]+)/.exec(String(syncError || ''))
  return m && m[1] in ADD_ONE_WORDS ? (m[1] as AddOneOutcome) : null
}

type Deps = Parameters<typeof addOneLeadToMailchimp>[1] & { addOneImpl?: typeof addOneLeadToMailchimp }

async function writeMark(db: any, ids: string[], mark: WaitMark, now: number) {
  if (!ids.length) return
  const { error } = await db.from('leads').update({ mailchimp_status: mark.mailchimp_status, mailchimp_sync_error: mark.mailchimp_sync_error, updated_at: new Date(now).toISOString() }).in('id', ids)
  if (error) console.error('[mailchimp-waiting] mark not saved', { count: ids.length, status: mark.mailchimp_status, error: error.message })
}

/**
 * Record what one try left (called right after the owner's own try, and by
 * the hourly retry). Reads the choice date itself when not given.
 */
export async function recordTry(leadId: string, result: AddOneResult | null, deps: { db?: any; now?: () => number; choiceAt?: string | null } = {}): Promise<WaitMark | null> {
  if (!result) return null
  const db = deps.db || supabaseService
  const now = (deps.now || Date.now)()
  let choiceAt = deps.choiceAt
  if (choiceAt === undefined) {
    const { data } = await db.from('leads').select('mailchimp_choice_at').eq('id', leadId).maybeSingle()
    choiceAt = data?.mailchimp_choice_at ?? null
  }
  const mark = markFor(result.outcome, choiceAt, now)
  if (mark) await writeMark(db, [leadId], mark, now)
  return mark
}

export type RetryReport = { ok: true; tried: number; sent: number; waiting: number; stopped: number; gaveUp: number; journeyCheck: 'clear' | 'live' | 'unreadable' | 'not_asked' } | { ok: false; reason: string }

/**
 * The hourly retry for one location: everyone whose choice is 'in', never
 * sent, not stopped and not given up. Oldest choice first, 50 at most.
 */
export async function retryWaiting(locationUuid: string, deps: Deps = {}): Promise<RetryReport> {
  const db = deps.db || supabaseService
  const now = (deps.now || Date.now)()
  const addOne = deps.addOneImpl || addOneLeadToMailchimp
  const flowsOf = deps.readFlowsImpl || readFlows
  if (!mailchimpOpenFor(locationUuid)) return { ok: false, reason: 'not_open' }

  const { data: people, error } = await db.from('leads')
    .select('id, mailchimp_choice_at, mailchimp_status, mailchimp_sync_error')
    .eq('location_uuid', locationUuid).eq('mailchimp_choice', 'in')
    .or('mailchimp_status.is.null,mailchimp_status.eq.waiting')
    .order('mailchimp_choice_at', { ascending: true }).limit(RETRY_BATCH)
  if (error) return { ok: false, reason: 'read_failed' }
  const report = { ok: true as const, tried: 0, sent: 0, waiting: 0, stopped: 0, gaveUp: 0, journeyCheck: 'not_asked' as 'clear' | 'live' | 'unreadable' | 'not_asked' }
  if (!people?.length) return report

  // Past 30 days: given up, with the last reason kept. Not tried again.
  const due: any[] = []
  for (const p of people) {
    const end = giveUpAt(p.mailchimp_choice_at)
    if (!end || now >= end.getTime()) {
      await writeMark(db, [p.id], { mailchimp_status: 'gave_up', mailchimp_sync_error: `gave_up: ${reasonOf(p.mailchimp_sync_error) || 'mailchimp_unreadable'}` }, now)
      report.gaveUp++
    } else due.push(p)
  }
  if (!due.length) return report

  // The ONE journey check for this location, this hour. Only when the
  // location could send at all (otherwise each try stops on its own lock
  // before Mailchimp is asked anything).
  const { data: loc } = await db.from('locations')
    .select('mailchimp_connected, mailchimp_access_token, mailchimp_server_prefix, mailchimp_list_id, mailchimp_sync_live, mailchimp_first_sync_at')
    .eq('id', locationUuid).maybeSingle()
  const ready = !!(loc && loc.mailchimp_connected && loc.mailchimp_access_token && loc.mailchimp_server_prefix && loc.mailchimp_list_id && loc.mailchimp_sync_live && loc.mailchimp_first_sync_at)
  if (ready) {
    const flows = await flowsOf({ token: loc.mailchimp_access_token, serverPrefix: loc.mailchimp_server_prefix, listId: loc.mailchimp_list_id, fetchImpl: deps.fetchImpl, sleep: deps.sleep })
    const blocked: AddOneOutcome | null = !flows.ok ? 'mailchimp_unreadable' : flows.mustPause.length ? 'signup_flows_live' : null
    report.journeyCheck = !flows.ok ? 'unreadable' : blocked ? 'live' : 'clear'
    if (blocked) {
      // Everyone here waits; nobody is tried, Mailchimp is asked nothing more.
      await writeMark(db, due.map((p) => p.id), { mailchimp_status: 'waiting', mailchimp_sync_error: `waiting: ${blocked}` }, now)
      report.waiting += due.length
      return report
    }
  }

  for (const p of due) {
    report.tried++
    const r = await addOne(p.id, deps)
    const mark = await recordTry(p.id, r, { db, now: () => now, choiceAt: p.mailchimp_choice_at })
    if (!mark) report.sent++
    else if (mark.mailchimp_status === 'waiting') report.waiting++
    else if (mark.mailchimp_status === 'gave_up') report.gaveUp++
    else report.stopped++
  }
  return report
}

export type WaitingPerson = { id: string; name: string | null; email: string | null; state: 'waiting' | 'gave_up'; reason: AddOneOutcome | null; why: string; chosenAt: string | null; giveUpAt: string | null }

/** Why, in an owner's words (the add's own words, without "Not sent… :"). */
export function waitingWhy(reason: AddOneOutcome | null): string {
  if (!reason) return 'Mailchimp couldn’t take them yet.'
  const w = ADD_ONE_WORDS[reason].replace(/^Not sent to Mailchimp( yet)?:\s*/i, '')
  return w.charAt(0).toUpperCase() + w.slice(1)
}

/**
 * The Mailchimp screen's "Waiting to go to Mailchimp" list: everyone still
 * waiting, and anyone given up on in the last 30 days. Never the Recycle Bin.
 * Reads only.
 */
export async function listWaiting(locationUuid: string, deps: { db?: any; now?: () => number } = {}): Promise<{ ok: true; people: WaitingPerson[] } | { ok: false }> {
  const db = deps.db || supabaseService
  const now = (deps.now || Date.now)()
  const { data, error } = await db.from('leads')
    .select('id, name, email, is_junk, archived_at, mailchimp_status, mailchimp_sync_error, mailchimp_choice_at, updated_at')
    .eq('location_uuid', locationUuid).eq('mailchimp_choice', 'in')
    .in('mailchimp_status', ['waiting', 'gave_up'])
    .order('mailchimp_choice_at', { ascending: true }).limit(500)
  if (error) return { ok: false }
  const people: WaitingPerson[] = []
  for (const r of data || []) {
    if (r.is_junk === true || r.archived_at) continue
    const end = giveUpAt(r.mailchimp_choice_at)
    if (r.mailchimp_status === 'gave_up' && end && now - end.getTime() > WAIT_DAYS * DAY_MS) continue
    const reason = reasonOf(r.mailchimp_sync_error)
    people.push({ id: r.id, name: r.name ?? null, email: r.email ?? null, state: r.mailchimp_status, reason, why: waitingWhy(reason), chosenAt: r.mailchimp_choice_at ?? null, giveUpAt: end ? end.toISOString() : null })
  }
  return { ok: true, people }
}

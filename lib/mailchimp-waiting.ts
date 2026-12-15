// lib/mailchimp-waiting.ts
// ─────────────────────────────────────────────────────────────
// THE WAITING MARKS (Kevin, 2026-11-28 night). The hourly adds that used to
// live here were replaced on 2026-11-29 by the one live sync
// (lib/mailchimp-live.ts), which writes these same marks. What is left here:
//
//   · markFor / recordTry — what one try leaves on the person (the Mailchimp
//     icon's put-back, and the live sync).
//   · listWaiting — the Mailchimp screen's "Waiting to go to Mailchimp" list.
//   · locationReady — can a location send at all.
//
// THE RETRY (the limit Kevin approved, lib/mailchimp-wait-rules.ts):
//   · STOPS AT ONCE for a reason that cannot clear up (marked not_sent).
//   · KEEPS TRYING for one that can, every run, 30 days from the first time
//     they were held up; then gave_up, the reason kept.
//
// No new column. The mark is in leads.mailchimp_status / mailchimp_sync_error:
//     waiting / waiting_restore   'waiting: <reason> since <ISO>'
//     not_sent                    'not_sent: <reason>'
//     gave_up / gave_up_restore   'gave_up: <reason> since <ISO>'
// (_restore: Bee Hub archived them when their icon was greyed, and is putting
// them back — lib/mailchimp-member-archive.ts.) Nothing here emails anyone.
// ─────────────────────────────────────────────────────────────

import { supabaseService } from './supabase-service'
import { mailchimpSendingOn } from './mailchimp-rollout'
import { ADD_ONE_WORDS, type AddOneOutcome, type AddOneResult } from './mailchimp-sync'
import { BEE_HUB_ARCHIVED } from './mailchimp-member-archive'
import { WAIT_DAYS, KEEPS_TRYING_OUTCOMES, STOPS_AT_ONCE_OUTCOMES, NOT_HELD_OUTCOMES, willKeepTrying } from './mailchimp-wait-rules'

export { WAIT_DAYS, willKeepTrying }
const DAY_MS = 24 * 60 * 60 * 1000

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

/** Can this location send at all? The roll-out list, the connection, the audience, and the set-up finished. */
export function locationReady(loc: any, sendingOn: (id: string) => boolean = mailchimpSendingOn): boolean {
  return !!(loc && loc.mailchimp_connected && loc.mailchimp_access_token && loc.mailchimp_server_prefix && loc.mailchimp_list_id && sendingOn(loc.id) && loc.mailchimp_first_sync_at)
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

// lib/mailchimp-said-no.ts
// ─────────────────────────────────────────────────────────────
// FL-136 (Kevin, 2026-12-10): AN UNSUBSCRIBE IN MAILCHIMP COMES BACK TO
// BEE HUB, so Bee Hub stops emailing the person who asked it to stop.
//
// THE ONE RULE: Bee Hub acts only on what Mailchimp SAYS THE CONTACT'S STATUS
// IS, asked by GET, never on what a notification claims. Mailchimp's docs do
// not define the notification's "action" or "reason" values (read
// 2026-12-10), so the notification is only a nudge to ask.
//
//   status 'unsubscribed' → the person said no:
//       · the shared no-marketing list, through marketing_unsubscribe_from_
//         mailchimp — the same path the set-up import uses. Every lead email
//         (drips, stage emails, the welcome) checks that list before sending.
//       · partners at this location with that address, through
//         partner_unsubscribe_from_mailchimp (migrations/partner_unsubscribe_
//         from_mailchimp.sql), then CHECKED with partner_send_block_reason —
//         the one function every partner send asks. Neither store is read here.
//   status 'cleaned' → Mailchimp could not deliver (a bounce). NOT a person
//       saying no: the refused list (held at once), never the no-marketing list.
//   anything else — 'archived' (Bee Hub's grey icon, a bin, an owner's archive
//       in Mailchimp), 'subscribed', 'pending', 'transactional', not there —
//       → nothing. Archiving is never read back as an unsubscribe.
//
// Two ways in, one function each:
//   · the notification (app/api/mailchimp/webhook), for one address: ask, act.
//   · the catch-up, every 15 minutes in the live sync's run
//     (app/api/cron/mailchimp-live): Mailchimp's lists of unsubscribed and
//     cleaned contacts changed in the last LOOKBACK_DAYS — so a lost
//     notification is still caught at the next run.
// Both are safe to repeat: an address already on a list is left as it is.
// ─────────────────────────────────────────────────────────────

import { supabaseService } from './supabase-service'
import { apiBase } from './mailchimp'
import { emailKey } from './mailchimp-rules'
import { memberHash } from './mailchimp-member-archive'
import { recordSaidNo, recordRefusal, loadRefusals, isHeld } from './mailchimp-refusals'

// Mailchimp READS only (GET), with the same retries as the rest (429 / 5xx:
// 1 s, 2 s, 4 s). Its own copy, not the sending engine's: the notification
// route loads this file, and must load no sending code (lib/mailchimp-ongoing.test.ts).
const RETRIES = 3
async function mcRead(doFetch: any, sleep: (ms: number) => Promise<void>, token: string, url: string): Promise<{ status: number; body: any } | null> {
  for (let attempt = 0; ; attempt++) {
    let res: any
    try { res = await doFetch(url, { method: 'GET', headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' }) }
    catch { if (attempt < RETRIES) { await sleep(1000 * 2 ** attempt); continue } return null }
    if ((res.status === 429 || res.status >= 500) && attempt < RETRIES) { await sleep(1000 * 2 ** attempt); continue }
    let body: any = null
    try { body = JSON.parse(await res.text()) } catch { body = null }
    return { status: res.status, body }
  }
}
/** One contact's status: its status, 'absent' (404), or 'unreadable'. */
async function mcGetStatus(doFetch: any, sleep: (ms: number) => Promise<void>, token: string, url: string): Promise<{ status: string } | 'absent' | 'unreadable'> {
  const r = await mcRead(doFetch, sleep, token, url)
  if (!r) return 'unreadable'
  if (r.status === 404) return 'absent'
  if (r.status === 200 && r.body) return { status: String(r.body.status || 'unknown') }
  return 'unreadable'
}
async function mcGet(doFetch: any, sleep: (ms: number) => Promise<void>, token: string, url: string): Promise<{ ok: true; body: any } | { ok: false }> {
  const r = await mcRead(doFetch, sleep, token, url)
  return r && r.status >= 200 && r.status < 300 && r.body ? { ok: true, body: r.body } : { ok: false }
}

/** How far back the 15-minute catch-up looks. Covers a stopped cron for days, not just one lost notification. */
export const LOOKBACK_DAYS = 7

type Deps = {
  db?: any
  fetchImpl?: (url: string, init: any) => Promise<any>
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  dryRun?: boolean
}

export type SaidNoOutcome =
  | 'said_no'            // unsubscribed in Mailchimp: no-marketing list (+ partners)
  | 'already_said_no'    // unsubscribed, and Bee Hub already had them as no
  | 'bounced'            // cleaned: the refused list
  | 'already_bounced'
  | 'not_a_no'           // archived / subscribed / pending / anything else: nothing
  | 'not_there'
  | 'unreadable'         // Mailchimp could not be asked: nothing written, try again
  | 'not_saved'          // a write failed: try again

export type SaidNoResult = { email: string; status: string | null; outcome: SaidNoOutcome; partnersBlocked?: number; partnersStillOpen?: number }

type Loc = { id: string; listId: string; token: string; prefix: string }

/** What Bee Hub does with one Mailchimp status. The heart of FL-136. */
export async function actOnStatus(loc: Loc, rawEmail: string, status: string | null, deps: Deps = {}): Promise<SaidNoResult> {
  const db = deps.db || supabaseService
  const email = emailKey(rawEmail) || ''
  if (!email) return { email: String(rawEmail || ''), status, outcome: 'not_a_no' }
  if (status === 'unsubscribed') return markSaidNo(db, loc, email, deps)
  if (status === 'cleaned') return markBounced(db, loc, email, deps)
  return { email, status, outcome: status ? 'not_a_no' : 'not_there' }
}

async function markSaidNo(db: any, loc: Loc, email: string, deps: Deps): Promise<SaidNoResult> {
  // Partners at this location with this address: by id, so the check below
  // can ask partner_send_block_reason about each.
  // (Exact address, any capitals — mailchimp_records_for — never a pattern
  // match, where "_" in an address would match any letter.)
  const rf = await db.rpc('mailchimp_records_for', { p_location: loc.id, p_keys: [email] })
  if (rf?.error) return { email, status: 'unsubscribed', outcome: 'not_saved' }
  const ids = (rf.data || []).filter((r: any) => r.kind === 'partner').map((r: any) => r.record_id)
  let partners: Array<{ id: string }> = []
  if (ids.length) {
    const { data, error: pErr } = await db.from('partners').select('id').in('id', ids).is('deleted_at', null)
    if (pErr) return { email, status: 'unsubscribed', outcome: 'not_saved' }
    partners = data || []
  }
  const before = await blockedCount(db, (partners || []).map((p: any) => p.id))
  if (before === null) return { email, status: 'unsubscribed', outcome: 'not_saved' }
  const { data: listed, error: lErr } = await db.rpc('marketing_address_said_no', { p_email: email })
  if (lErr) return { email, status: 'unsubscribed', outcome: 'not_saved' }
  const alreadyNo = listed === true && before === (partners || []).length
  if (deps.dryRun) return { email, status: 'unsubscribed', outcome: alreadyNo ? 'already_said_no' : 'said_no', partnersBlocked: before, partnersStillOpen: (partners || []).length - before }
  if (listed !== true && !(await recordSaidNo(loc.id, loc.listId, email, 'unsubscribed in Mailchimp', { db }))) return { email, status: 'unsubscribed', outcome: 'not_saved' }
  if ((partners || []).length && before < (partners || []).length) {
    const r = await db.rpc('partner_unsubscribe_from_mailchimp', { p_email: email, p_location: loc.id })
    if (r?.error) return { email, status: 'unsubscribed', outcome: 'not_saved' }
  }
  // Checked, through the one function every partner send asks.
  const after = await blockedCount(db, (partners || []).map((p: any) => p.id))
  if (after === null || after < (partners || []).length) return { email, status: 'unsubscribed', outcome: 'not_saved', partnersBlocked: after ?? 0, partnersStillOpen: (partners || []).length - (after ?? 0) }
  return { email, status: 'unsubscribed', outcome: alreadyNo ? 'already_said_no' : 'said_no', partnersBlocked: after, partnersStillOpen: 0 }
}

/** How many of these partners partner_send_block_reason says are blocked. null = it could not be asked. */
async function blockedCount(db: any, ids: string[]): Promise<number | null> {
  let n = 0
  for (const id of ids) {
    const { data, error } = await db.rpc('partner_send_block_reason', { p_partner_id: id })
    if (error) return null
    if (data === 'unsubscribed' || data === 'address_unsubscribed') n++
  }
  return n
}

async function markBounced(db: any, loc: Loc, email: string, deps: Deps): Promise<SaidNoResult> {
  const refusals = await loadRefusals(loc.id, { db })
  if (!refusals.ok) return { email, status: 'cleaned', outcome: 'not_saved' }
  const was = refusals.byKey.get(email)
  if (was && isHeld(was) && was.mailchimp_code === 'cleaned') return { email, status: 'cleaned', outcome: 'already_bounced' }
  if (deps.dryRun) return { email, status: 'cleaned', outcome: 'bounced' }
  const at = new Date((deps.now || Date.now)()).toISOString()
  const ok = await recordRefusal(loc.id, email, { kind: 'invalid', code: 'cleaned', text: 'Mailchimp cleaned this address: it could not be delivered to.' }, at, was, { db })
  return { email, status: 'cleaned', outcome: ok ? 'bounced' : 'not_saved' }
}

/** One address: ask Mailchimp, then act on its answer. The notification's door. */
export async function checkOneAddress(loc: Loc, rawEmail: string, deps: Deps = {}): Promise<SaidNoResult> {
  const doFetch = deps.fetchImpl || ((url: string, init: any) => fetch(url, init) as any)
  const sleep = deps.sleep || ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const email = emailKey(rawEmail) || ''
  if (!email) return { email: String(rawEmail || ''), status: null, outcome: 'not_a_no' }
  const look = await mcGetStatus(doFetch, sleep, loc.token, `${apiBase(loc.prefix)}lists/${encodeURIComponent(loc.listId)}/members/${memberHash(email)}?fields=status`)
  if (look === 'unreadable') return { email, status: null, outcome: 'unreadable' }
  return actOnStatus(loc, email, look === 'absent' ? null : look.status, deps)
}

export type CatchUpReport = { ok: boolean; reason?: string; looked: number; saidNo: number; alreadyNo: number; bounced: number; alreadyBounced: number; notSaved: number; results?: SaidNoResult[] }

/** The 15-minute catch-up for one location: unsubscribed and cleaned contacts changed lately. */
export async function catchUpSaidNo(loc: Loc, deps: Deps = {}): Promise<CatchUpReport> {
  const doFetch = deps.fetchImpl || ((url: string, init: any) => fetch(url, init) as any)
  const sleep = deps.sleep || ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = (deps.now || Date.now)()
  const since = new Date(now - LOOKBACK_DAYS * 86400e3).toISOString().replace(/\.\d+Z$/, '+00:00')
  const report: CatchUpReport = { ok: true, looked: 0, saidNo: 0, alreadyNo: 0, bounced: 0, alreadyBounced: 0, notSaved: 0, ...(deps.dryRun ? { results: [] } : {}) }
  for (const status of ['unsubscribed', 'cleaned'] as const) {
    for (let offset = 0; ; offset += 1000) {
      const url = `${apiBase(loc.prefix)}lists/${encodeURIComponent(loc.listId)}/members?status=${status}&since_last_changed=${encodeURIComponent(since)}&count=1000&offset=${offset}&fields=total_items,members.email_address,members.status`
      const r = await mcGet(doFetch, sleep, loc.token, url)
      if (!r.ok) return { ...report, ok: false, reason: `mailchimp_unreadable (${status})` }
      const rows = Array.isArray(r.body?.members) ? r.body.members : []
      for (const m of rows) {
        report.looked++
        // The member's own status, as Mailchimp lists it — never the list we asked for.
        const res = await actOnStatus(loc, String(m?.email_address || ''), String(m?.status || ''), deps)
        report.results?.push(res)
        if (res.outcome === 'said_no') report.saidNo++
        else if (res.outcome === 'already_said_no') report.alreadyNo++
        else if (res.outcome === 'bounced') report.bounced++
        else if (res.outcome === 'already_bounced') report.alreadyBounced++
        else if (res.outcome === 'not_saved') report.notSaved++
      }
      if (!rows.length || offset + rows.length >= Number(r.body?.total_items || 0)) break
    }
  }
  if (report.notSaved) console.error('[mailchimp-said-no] not saved', { location: loc.id, count: report.notSaved })
  return report
}

/** A location's connection, if it may be read at all (open, connected, a list). */
export async function saidNoLocation(db: any, locationUuid: string): Promise<Loc | null> {
  const { data: l, error } = await db.from('locations')
    .select('id, mailchimp_connected, mailchimp_access_token, mailchimp_server_prefix, mailchimp_list_id').eq('id', locationUuid).maybeSingle()
  if (error || !l || !l.mailchimp_connected || !l.mailchimp_access_token || !l.mailchimp_server_prefix || !l.mailchimp_list_id) return null
  return { id: l.id, listId: String(l.mailchimp_list_id), token: String(l.mailchimp_access_token), prefix: String(l.mailchimp_server_prefix) }
}

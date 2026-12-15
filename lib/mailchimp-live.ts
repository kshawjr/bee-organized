// lib/mailchimp-live.ts
// ─────────────────────────────────────────────────────────────
// THE ONE LIVE MAILCHIMP SYNC (Kevin, 2026-11-29). Every module — clients,
// Nurturing, and the Network & Partners list — reaches Mailchimp this one way:
//
//   1. A database trigger marks a record "changed" (migrations/
//      mailchimp_live_sync.sql lists every table and column it watches).
//   2. Every 15 minutes this worker (/api/cron/mailchimp-live) takes the
//      changed records, works out what each Mailchimp contact SHOULD show, and
//      sends ONLY what differs from what it last sent (mailchimp_sent).
//   3. Anything that could not go (Mailchimp down, a live journey, a check that
//      could not be made) stays on the list and is tried again next run, for up
//      to 30 days (lib/mailchimp-wait-rules.ts), then given up with the reason kept.
//
// It replaces the hourly adds and the hourly tag refresh. "Last synced" on the
// Mailchimp screen is the last time something was really sent.
//
// ONE MAILCHIMP CONTACT = ONE ADDRESS IN ONE AUDIENCE. Two Bee Hub records with
// the same address at a location (two leads, or a client who is also on the
// Network list) are ONE contact; their wishes are merged (mergeMember):
//   · a greyed Mailchimp icon on any of them → the contact is left alone (the
//     icon itself archives and puts back, lib/mailchimp-icon.ts);
//   · a check that could not be made → held, nothing sent;
//   · anyone said no → unsubscribed in Mailchimp (never re-subscribed);
//   · otherwise, anyone who belongs → in, with every record's tags;
//   · someone is only "not yet" (back in the Inbox after a website
//     resubmission, an address Mailchimp keeps refusing) → left as they are;
//   · nobody → if Bee Hub put them there, archived (binned, junk, deleted,
//     closed as a duplicate, moved to another location, address removed).
//     Never someone Bee Hub did not send.
//
// WHO BELONGS
//   Leads: past the Inbox (the same live status the Inbox reads), an email,
//   not in the Recycle Bin, not junk, not closed as a duplicate, never said no
//   (their record, the shared no-marketing list), an address Mailchimp has not
//   kept refusing.
//   Partners (the Network & Partners list): not deleted, an email, and
//   partner_send_block_reason says nothing blocks them. An unsubscribe there
//   is a "no" here; a check that fails is a hold.
//
// WHAT IS SENT (Kevin's rulings)
//   · New people: Mailchimp's 500-at-a-time add, update_existing:false, so
//     nobody already there is changed by the add. Never an address the owner
//     archived in Mailchimp.
//   · People already there: email, first and last name, and "no marketing"
//     go through (PATCH). Their status is never set to subscribed.
//   · Tags, added and removed ONE BY ONE, never the whole set replaced
//     (Mailchimp's tag call, 500 people per tag at a time; the 500-member add
//     cannot carry tags — Mailchimp's own schema, read 2026-11-29):
//       leads    'Bee Hub: Client|Past client|Never', 'Bee Hub: Nurturing|Active',
//                project type, source, and the owner's own tags — kept current
//       partners 'Bee Hub: Network', plus 'Bee Hub: Partner' / 'Bee Hub: Vendor'
//                where network_types says so
//     Only a tag Bee Hub itself sent is ever removed — plus, the first time
//     Bee Hub touches a contact, the other status tags of a group Bee Hub owns
//     and the old single-status tags (OLD_STATUS_TAGS, exact spelling, never
//     an owner's own tag).
//
// THE LOCKS, every run, every location
//   · Test Location only before roll-out (lib/mailchimp-rollout.ts); Kevin's
//     switch, the connection, the audience, the set-up finished.
//   · THE JOURNEY CHECK, FRESH BEFORE EACH SEND — no caching (Kevin): read right
//     before this location's writes, and again right before its tags.
//       unreadable → nothing is sent at this location;
//       a live sign-up journey → nobody is added (others still update);
//       a live journey that starts on a tag → that tag is held back;
//       a live journey that starts on something Bee Hub can't name → no tag
//       is added or removed at this location.
//   · Nothing here emails anyone from Bee Hub.
// ─────────────────────────────────────────────────────────────

import { supabaseService } from './supabase-service'
import { apiBase } from './mailchimp'
import { emailKey } from './mailchimp-rules'
import { readFlows, type FlowsRead } from './mailchimp-flows'
import { mailchimpOpenFor, MAILCHIMP_OPEN_LOCATIONS } from './mailchimp-rollout'
import { catchUpSaidNo, saidNoLocation, saidNoHistoryState, readSaidNoHistory, type CatchUpReport, type HistoryReport } from './mailchimp-said-no'
import { ensureNotification, type NotifyResult } from './mailchimp-notification'
import { loadSaidNoSet } from './marketing-no-list'
import { loadRefusals, isHeld, recordRefusal, clearRefusal, recordSaidNo, classifyRefusal } from './mailchimp-refusals'
import { archiveMember, restoreArchivedMember, memberHash, BEE_HUB_ARCHIVED } from './mailchimp-member-archive'
import { BUYER_TAGS, STAGE_TAGS } from './mailchimp-status-tags'
import { mcWrite, mcGetStatus, readArchivedKeys, SegmentCache, loadRowsAndTagsWithStatus, BATCH_SIZE } from './mailchimp-sync'
import { WAIT_DAYS } from './mailchimp-wait-rules'
import { markFor, locationReady } from './mailchimp-waiting'
import { DUPLICATE_REASONS } from './network/nurturing'
import { scrub } from './mailchimp-audience-look'
import { TAG_CATEGORY } from './tags'
import { partnerBlock } from './mailchimp-partners-first'

const DAY_MS = 24 * 60 * 60 * 1000
/** How often the worker runs (vercel.json), and what the Mailchimp screen promises. */
export const LIVE_EVERY_MINUTES = 15
export const LIVE_PROMISE = `Changes reach Mailchimp within ${LIVE_EVERY_MINUTES} minutes.`
/** The route may run 300 s; stop starting new work after this. */
export const LIVE_TIME_BUDGET_MS = 240_000
/** The most of one run the full read of old unsubscribes may use (it carries on next run). */
export const HISTORY_BUDGET_MS = 150_000
/** Changed records taken per run (the rest wait for the next run). */
export const DUE_LIMIT = 2000

export const NETWORK_TAG = 'Bee Hub: Network'
export const PARTNER_TAG = 'Bee Hub: Partner'
export const VENDOR_TAG = 'Bee Hub: Vendor'
export const NETWORK_TAGS = [NETWORK_TAG, PARTNER_TAG, VENDOR_TAG] as const
const STATUS_TAGS: readonly string[] = [...BUYER_TAGS, ...STAGE_TAGS]

// The single status tag Bee Hub used to send, and the plain two-tag names sent
// before the "Bee Hub: " prefix (Kevin, 2026-11-28). Cleared once per contact,
// exact spelling only, never one of the person's own tags or a tag an owner
// made in Bee Hub with that name.
export const OLD_STATUS_TAGS: readonly string[] = ['New', 'Attempting', 'Past', 'no_contact', 'Client', 'Past client', 'Never', 'Nurturing', 'Active']

const lc = (s: string) => s.trim().toLowerCase()
function dedupe(tags: Array<string | null | undefined>): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const t of tags) {
    if (typeof t !== 'string' || !t.trim()) continue
    if (seen.has(lc(t))) continue
    seen.add(lc(t)); out.push(t.trim())
  }
  return out
}

// ── Pure: the partner tags ───────────────────────────────────
/** 'Bee Hub: Network' for everyone on the list, plus Partner / Vendor where known. */
export function partnerTags(networkTypes: unknown): string[] {
  const t = Array.isArray(networkTypes) ? networkTypes.map((x) => String(x).trim().toLowerCase()) : []
  return [NETWORK_TAG, ...(t.includes('partner') ? [PARTNER_TAG] : []), ...(t.includes('vendor') ? [VENDOR_TAG] : [])]
}

// ── Pure: what each record wants, and the contact's merged want ──
export type RecordWant =
  | { key: string; state: 'skip' | 'out' | 'leave' | 'no'; why?: string }
  | { key: string; state: 'hold'; reason: string; why?: string }
  | { key: string; state: 'in'; kind: 'lead'; fname: string; lname: string; createdAt: string; buyer: string; stage: string | null; own: string[]; restore: boolean }
  | { key: string; state: 'in'; kind: 'partner'; fname: string; lname: string; createdAt: string; tags: string[] }

export type MemberWant =
  | { action: 'skip' }
  | { action: 'hold'; reason: string }
  | { action: 'no' }
  | { action: 'gone' }
  | { action: 'in'; fname: string; lname: string; tags: string[]; own: string[]; lead: boolean; partner: boolean; restore: boolean }

const BUYER_RANK: readonly string[] = ['Bee Hub: Client', 'Bee Hub: Past client', 'Bee Hub: Never']
const STAGE_RANK: readonly string[] = ['Bee Hub: Active', 'Bee Hub: Nurturing']

export function mergeMember(records: readonly RecordWant[]): MemberWant {
  if (records.some((r) => r.state === 'skip')) return { action: 'skip' }
  const hold = records.find((r) => r.state === 'hold') as Extract<RecordWant, { state: 'hold' }> | undefined
  if (hold) return { action: 'hold', reason: hold.reason }
  if (records.some((r) => r.state === 'no')) return { action: 'no' }
  const ins = records.filter((r): r is Extract<RecordWant, { state: 'in' }> => r.state === 'in')
  // Nobody belongs, but someone is only "not yet" (back in the Inbox, an
  // address Mailchimp keeps refusing): left exactly as they are, never archived.
  if (!ins.length) return records.some((r) => r.state === 'leave') ? { action: 'skip' } : { action: 'gone' }
  const leads = ins.filter((r): r is Extract<RecordWant, { kind: 'lead' }> => r.kind === 'lead').sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const partners = ins.filter((r): r is Extract<RecordWant, { kind: 'partner' }> => r.kind === 'partner').sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const buyer = BUYER_RANK.find((b) => leads.some((l) => l.buyer === b)) || null
  const stage = STAGE_RANK.find((s) => leads.some((l) => l.stage === s)) || null
  const own = dedupe(leads.flatMap((l) => l.own)).filter((t) => !STATUS_TAGS.some((s) => lc(s) === lc(t)) && !NETWORK_TAGS.some((n) => lc(n) === lc(t)))
  const tags = dedupe([buyer, stage, ...own, ...partners.flatMap((p) => p.tags)])
  const named = [...leads, ...partners].find((r) => r.fname.trim() || r.lname.trim())
  return { action: 'in', fname: named?.fname.trim() || '', lname: named?.lname.trim() || '', tags, own, lead: leads.length > 0, partner: partners.length > 0, restore: leads.some((l) => l.restore) }
}

// ── Pure: what to send, against what was last sent ───────────
export type SentRow = { location_id: string; list_id: string; email_key: string; records: string[]; fname: string | null; lname: string | null; status: 'subscribed' | 'unsubscribed' | 'archived' | 'absent'; tags: string[]; sent_at?: string | null }

export type Plan =
  | { kind: 'none' }
  | { kind: 'hold'; reason: string }
  | { kind: 'archive' }
  | { kind: 'unsubscribe' }
  | { kind: 'in'; add: 'new' | 'restore' | null; names: { FNAME?: string; LNAME?: string } | null; tagAdds: string[]; tagRemoves: string[]; oldRemoves: string[] }

export function planMember(want: MemberWant, sent: SentRow | null, oldTags: readonly string[] = []): Plan {
  if (want.action === 'skip') return { kind: 'none' }
  if (want.action === 'hold') return { kind: 'hold', reason: want.reason }
  if (want.action === 'gone') return sent?.status === 'subscribed' ? { kind: 'archive' } : { kind: 'none' }
  if (want.action === 'no') return sent && (sent.status === 'unsubscribed' || sent.status === 'absent') ? { kind: 'none' } : { kind: 'unsubscribe' }
  // in
  if (sent?.status === 'unsubscribed' && !want.restore) return { kind: 'none' } // never re-subscribed
  const add: 'new' | 'restore' | null = want.restore || sent?.status === 'archived' ? 'restore' : (!sent || sent.status === 'absent') ? 'new' : null
  const names: { FNAME?: string; LNAME?: string } = {}
  if (add !== 'new') {
    if (want.fname && want.fname !== (sent?.fname || '')) names.FNAME = want.fname
    if (want.lname && want.lname !== (sent?.lname || '')) names.LNAME = want.lname
  }
  const had = new Set((sent?.tags || []).map(lc))
  const wants = new Set(want.tags.map(lc))
  const tagAdds = want.tags.filter((t) => !had.has(lc(t)))
  const removes = (sent?.tags || []).filter((t) => !wants.has(lc(t)))
  if (!sent || sent.status === 'absent') {
    if (want.lead) removes.push(...STATUS_TAGS.filter((t) => !wants.has(lc(t))))
    if (want.partner) removes.push(PARTNER_TAG, VENDOR_TAG)
  }
  const tagRemoves = dedupe(removes).filter((t) => !wants.has(lc(t)))
  const oldRemoves = (!sent && want.lead) ? oldTags.filter((t) => !want.own.some((o) => lc(o) === lc(t))) : []
  const anything = add || Object.keys(names).length || tagAdds.length || tagRemoves.length || oldRemoves.length
  return anything ? { kind: 'in', add, names: Object.keys(names).length ? names : null, tagAdds, tagRemoves, oldRemoves } : { kind: 'none' }
}

// ── The run ───────────────────────────────────────────────────
type Deps = {
  db?: any
  fetchImpl?: (url: string, init: any) => Promise<any>
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  readFlowsImpl?: (args: any) => Promise<FlowsRead>
  saidNoImpl?: (emails: string[]) => Promise<Set<string>>
  historyStateImpl?: (db: any, locationUuid: string) => Promise<'done' | 'not_done' | 'unreadable'>
  partnerBlockImpl?: (db: any, partnerId: string) => Promise<string | null>
  open?: (locationUuid: string) => boolean
  /** Reads only — Bee Hub and Mailchimp GETs, the journey check included —
   *  and reports what it WOULD send. Nothing is written anywhere, and the
   *  changed records stay on the list for the real run. */
  dryRun?: boolean
  /** Only this location (the on-demand run, app/api/mailchimp/live-run). */
  onlyLocation?: string
  /** Tests: the locations the said-no catch-up looks at (default: the roll-out list). */
  saidNoLocations?: string[]
}

/** One contact in a dry run: what the real run would do, and why not if held. */
export type PreviewLine = {
  email: string
  records: string[]
  action: 'add' | 'put_back' | 'already_there' | 'left_alone' | 'update' | 'unsubscribe' | 'nothing_to_do' | 'archive' | 'email_change' | 'held'
  inMailchimpNow?: string
  names?: { FNAME?: string; LNAME?: string } | null
  tagAdds?: string[]
  tagRemoves?: string[]
  tagsHeld?: string[]
  held?: string
  renameFrom?: string
}

export type LiveReport = {
  due: number
  locations: number
  added: number; restored: number; updated: number; unsubscribed: number; archived: number
  tagsAdded: number; tagsRemoved: number; tagsHeld: string[]
  held: number; gaveUp: number; refused: number; notReady: number
  stopped: string | null
  /** FL-136: who said no (or bounced) in Mailchimp, caught up before anything is sent. */
  saidNo?: Record<string, CatchUpReport>
  /** The audience's notification to Bee Hub, made sure of every run. */
  notifications?: Record<string, NotifyResult>
  saidNoHistory?: Record<string, HistoryReport>
  dryRun?: boolean
  /** Dry run: every changed record that has no line in `preview`, and why. */
  notListed?: Array<{ record: string; email: string | null; why: string; words: string }>
  /** Dry run: due = records in preview lines + notListed (+ records at other locations, not looked at). */
  accounted?: { due: number; inPreview: number; notListed: number; otherLocations: number; addsUp: boolean }
  journeys?: { readable: boolean; signupLive: string[]; tagLive: string[]; otherLive: string[] }
  preview?: PreviewLine[]
}


const rkey = (kind: string, id: string) => `${kind}:${id}`

// Why a changed record gets no line in a dry run, in Kevin's words.
const NOT_LISTED_WORDS: Record<string, string> = {
  up_to_date: 'Already in Mailchimp exactly as Bee Hub would send them. Nothing to send.',
  still_in_inbox: 'Still a new enquiry in the Inbox. Not sent until they move past it; never archived for it.',
  address_refused: 'Mailchimp keeps refusing this address. Left alone.',
  icon_greyed: 'Their Mailchimp icon is greyed. The icon handles them; the live sync leaves them alone.',
  shares_address_left_alone: 'Shares an address with another record that is left alone (greyed, or still in the Inbox).',
  already_unsubscribed: 'Said no to marketing, and Mailchimp already has them unsubscribed. Nothing to send.',
  location_not_ready: 'Their location is not sending to Mailchimp. Not looked at.',
}
const GONE_WORDS: Record<string, string> = {
  no_email: 'No email address', recycle_bin: 'In the Recycle Bin', archived: 'Archived', duplicate_or_junk: 'Closed as a duplicate or a junk lead',
  deleted: 'Deleted', moved_away: 'Moved to another location', not_found: 'Not found', address_unsubscribed: 'Their address said no',
}
export function notListedWords(why: string): string {
  if (NOT_LISTED_WORDS[why]) return NOT_LISTED_WORDS[why]
  const never = why.endsWith('_never_sent')
  const base = GONE_WORDS[why.replace(/_never_sent$/, '')] || why
  return never ? `${base}, and Bee Hub never sent them to Mailchimp, so there is nothing to archive.` : `${base}.`
}
const splitName = (name: unknown): [string, string] => {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean)
  return parts.length ? [parts[0], parts.slice(1).join(' ')] : ['', '']
}

type Outcome = { held?: string; gaveUp?: boolean }

// Updates to someone ALREADY in Mailchimp (Kevin, 2026-11-29: email, name and
// "no marketing" go through). Here, not in lib/mailchimp-sync.ts, whose first
// send promises never to change anyone already there. Never sends
// status 'subscribed'. Retries 429 / 5xx like every other write.
async function mcPatch(doFetch: any, sleep: (ms: number) => Promise<void>, token: string, url: string, body: { email_address?: string; merge_fields?: Record<string, string>; status?: 'unsubscribed' }):
  Promise<{ ok: true } | { ok: false; detail: string }> {
  for (let attempt = 0; ; attempt++) {
    let res: any
    try {
      res = await doFetch(url, { method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' })
    } catch (err: any) {
      if (attempt < 3) { await sleep(1000 * 2 ** attempt); continue }
      return { ok: false, detail: String(err?.message || err) }
    }
    if (res.status >= 200 && res.status < 300) return { ok: true }
    if ((res.status === 429 || res.status >= 500) && attempt < 3) { await sleep(1000 * 2 ** attempt); continue }
    const text = await res.text?.().catch(() => '')
    return { ok: false, detail: `http ${res.status}: ${String(text || '').slice(0, 200)}` }
  }
}

export async function runLiveSync(deps: Deps = {}): Promise<LiveReport> {
  const db = deps.db || supabaseService
  const now = deps.now || Date.now
  const start = now()
  const startIso = new Date(start).toISOString()
  const report: LiveReport = { due: 0, locations: 0, added: 0, restored: 0, updated: 0, unsubscribed: 0, archived: 0, tagsAdded: 0, tagsRemoved: 0, tagsHeld: [], held: 0, gaveUp: 0, refused: 0, notReady: 0, stopped: null, saidNo: {}, notifications: {}, saidNoHistory: {}, ...(deps.dryRun ? { dryRun: true, preview: [], notListed: [] } : {}) }

  // FL-136, FIRST: who said no or bounced in Mailchimp lately, at every open,
  // connected location (sending switched on or not — Bee Hub's own emails must
  // stop either way). Before anything is sent, so nobody who just said no is
  // sent to in this run. A lost notification is caught here, every 15 minutes.
  const open = deps.open || mailchimpOpenFor
  const openIds = deps.saidNoLocations || Object.keys(MAILCHIMP_OPEN_LOCATIONS)
  for (const id of openIds) {
    if (deps.onlyLocation && id !== deps.onlyLocation) continue
    if (!open(id)) continue
    const loc = await saidNoLocation(db, id)
    if (!loc) continue
    // The audience's notification to Bee Hub (subscribe, unsubscribe, cleaned),
    // made or put right if it is missing or wrong (lib/mailchimp-notification.ts).
    report.notifications![id] = await ensureNotification(loc, { fetchImpl: deps.fetchImpl, dryRun: deps.dryRun })
    // The once-per-connection full read of old unsubscribes and bounces, if
    // choosing the audience did not finish it (lib/mailchimp-said-no.ts). Until
    // it is done, that location's first sync is held.
    if ((await (deps.historyStateImpl || saidNoHistoryState)(db, id)) !== 'done') {
      const left = LIVE_TIME_BUDGET_MS - (now() - start)
      report.saidNoHistory![id] = left > 20_000
        ? await readSaidNoHistory(loc, { db, fetchImpl: deps.fetchImpl, sleep: deps.sleep, now: deps.now, dryRun: deps.dryRun, saidNoImpl: deps.saidNoImpl as any, budgetMs: Math.min(HISTORY_BUDGET_MS, left - 15_000) })
        : { complete: false, reason: 'time', unsubscribedInMailchimp: 0, cleanedInMailchimp: 0, saidNo: 0, alreadyNo: 0, bounced: 0, alreadyBounced: 0, notSaved: 0, pages: 0, ms: 0 }
    }
    report.saidNo![id] = await catchUpSaidNo(loc, { db, fetchImpl: deps.fetchImpl, sleep: deps.sleep, now: deps.now, dryRun: deps.dryRun })
  }

  const { data: due, error: dueErr } = await db.from('mailchimp_changes').select('kind, record_id, changed_at, held_since, held_reason, tries')
    .lte('next_try_at', startIso).order('changed_at', { ascending: true }).limit(DUE_LIMIT)
  if (dueErr) { report.stopped = `changes_unreadable: ${dueErr.message}`; return report }
  report.due = (due || []).length
  if (!due?.length) return report

  // Where each changed record is now, and where Bee Hub last sent it.
  const leadIds = due.filter((d: any) => d.kind === 'lead').map((d: any) => d.record_id)
  const partnerIds = due.filter((d: any) => d.kind === 'partner').map((d: any) => d.record_id)
  const locOf = new Map<string, string>()
  for (let i = 0; i < leadIds.length; i += 200) {
    const { data, error } = await db.from('leads').select('id, location_uuid').in('id', leadIds.slice(i, i + 200))
    if (error) { report.stopped = `leads_unreadable: ${error.message}`; return report }
    for (const l of data || []) if (l.location_uuid) locOf.set(rkey('lead', l.id), l.location_uuid)
  }
  for (let i = 0; i < partnerIds.length; i += 200) {
    const { data, error } = await db.from('partners').select('id, location_id').in('id', partnerIds.slice(i, i + 200))
    if (error) { report.stopped = `partners_unreadable: ${error.message}`; return report }
    for (const p of data || []) if (p.location_id) locOf.set(rkey('partner', p.id), p.location_id)
  }
  const keys = due.map((d: any) => rkey(d.kind, d.record_id))
  const sentByRecord = new Map<string, SentRow[]>()
  for (let i = 0; i < keys.length; i += 200) {
    const { data, error } = await db.from('mailchimp_sent').select('*').overlaps('records', keys.slice(i, i + 200))
    if (error) { report.stopped = `sent_unreadable: ${error.message}`; return report }
    for (const s of data || []) for (const r of s.records || []) (sentByRecord.get(r) || sentByRecord.set(r, []).get(r)!).push(s)
  }
  const byLocation = new Map<string, Set<string>>()
  const add = (loc: string, k: string) => (byLocation.get(loc) || byLocation.set(loc, new Set()).get(loc)!).add(k)
  for (const k of keys) {
    const l = locOf.get(k); if (l) add(l, k)
    for (const s of sentByRecord.get(k) || []) add(s.location_id, k)
  }

  const outcomes = new Map<string, Outcome>()
  const note = (k: string, o: Outcome) => { const was = outcomes.get(k) || {}; outcomes.set(k, { held: was.held || o.held, gaveUp: was.gaveUp || o.gaveUp }) }
  const notReadyKeys = new Set<string>()
  if (deps.onlyLocation) for (const l of Array.from(byLocation.keys())) if (l !== deps.onlyLocation) byLocation.delete(l)
  for (const [loc, set] of Array.from(byLocation.entries())) {
    if (now() - start > LIVE_TIME_BUDGET_MS) { report.stopped = 'time_budget'; for (const k of Array.from(set)) note(k, { held: 'time' }); continue }
    report.locations++
    const r = await runLocation(loc, Array.from(set), sentByRecord, report, deps)
    if (r === 'not_ready') {
      report.notReady++
      for (const k of Array.from(set)) { notReadyKeys.add(k); if (deps.dryRun) report.notListed?.push({ record: k, email: null, why: 'location_not_ready', words: notListedWords('location_not_ready') }) }
      continue
    }
    for (const [k, o] of Array.from(r.entries())) note(k, o)
  }

  // A dry run writes nothing: every changed record stays for the real run.
  const looked = new Set<string>(Array.from(byLocation.values()).flatMap((x) => Array.from(x)))
  if (deps.dryRun) {
    // The counters say what the real run WOULD do (Kevin, 2026-12-10).
    const lines = report.preview || []
    const count = (...a: string[]) => lines.filter((l) => a.includes(l.action)).length
    report.added = count('add'); report.restored = count('put_back'); report.unsubscribed = count('unsubscribe'); report.archived = count('archive')
    report.updated = lines.filter((l) => l.action === 'email_change' || ((l.action === 'update' || l.action === 'already_there') && ((l.names && Object.keys(l.names).length) || (l.tagAdds || []).length || (l.tagRemoves || []).length))).length
    report.held = count('held')
    report.tagsAdded = lines.reduce((n, l) => n + (l.action === 'held' ? 0 : (l.tagAdds || []).length), 0)
    report.tagsRemoved = lines.reduce((n, l) => n + (l.action === 'held' ? 0 : (l.tagRemoves || []).length), 0)
    report.tagsHeld = dedupe(lines.flatMap((l) => l.tagsHeld || []))
    const dueKeys = new Set(due.map((d: any) => rkey(d.kind, d.record_id)))
    const inPreview = new Set(lines.flatMap((l) => l.records).filter((k) => dueKeys.has(k))).size
    const notListed = report.notListed?.length || 0
    const otherLocations = deps.onlyLocation ? due.filter((d: any) => !looked.has(rkey(d.kind, d.record_id))).length : 0
    report.accounted = { due: report.due, inPreview, notListed, otherLocations, addsUp: inPreview + notListed + otherLocations === report.due }
  }
  if (deps.dryRun) { console.info('[mailchimp-live] dry run', JSON.stringify({ due: report.due, contacts: report.preview?.length || 0 })); return report }

  // Close each changed record: done → off the list (unless it changed again
  // during this run); held → tried again next run, given up after 30 days.
  // Only the records this run looked at (onlyLocation leaves the rest alone).
  const nowIso = new Date(now()).toISOString()
  for (const d of due) {
    const k = rkey(d.kind, d.record_id)
    if (deps.onlyLocation && !looked.has(k)) continue
    const o = outcomes.get(k)
    if (o?.held === 'time') continue
    if (notReadyKeys.has(k) && !o) {
      await db.from('mailchimp_changes').update({ next_try_at: new Date(now() + 60 * 60 * 1000).toISOString() }).eq('kind', d.kind).eq('record_id', d.record_id).lte('changed_at', startIso)
      continue
    }
    if (!o?.held) {
      await db.from('mailchimp_changes').delete().eq('kind', d.kind).eq('record_id', d.record_id).lte('changed_at', startIso)
      continue
    }
    const since = d.held_since || nowIso
    if (now() - Date.parse(since) >= WAIT_DAYS * DAY_MS) {
      report.gaveUp++
      await db.from('mailchimp_changes').delete().eq('kind', d.kind).eq('record_id', d.record_id)
      continue
    }
    report.held++
    await db.from('mailchimp_changes').update({ held_since: since, held_reason: o.held, tries: (d.tries || 0) + 1, next_try_at: new Date(now() + (LIVE_EVERY_MINUTES - 1) * 60 * 1000).toISOString() })
      .eq('kind', d.kind).eq('record_id', d.record_id)
  }
  console.info('[mailchimp-live]', JSON.stringify(report))
  return report
}

// ── One location ─────────────────────────────────────────────
async function runLocation(locationUuid: string, changedKeys: string[], sentByRecord: Map<string, SentRow[]>, report: LiveReport, deps: Deps): Promise<Map<string, Outcome> | 'not_ready'> {
  const db = deps.db || supabaseService
  const doFetch = deps.fetchImpl || ((url: string, init: any) => fetch(url, init) as any)
  const sleep = deps.sleep || ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = deps.now || Date.now
  const open = deps.open || mailchimpOpenFor
  const flowsOf = deps.readFlowsImpl || readFlows
  const saidNoOf = deps.saidNoImpl || loadSaidNoSet
  const blockOf = deps.partnerBlockImpl || partnerBlock
  const out = new Map<string, Outcome>()
  const holdAll = (keys: Iterable<string>, reason: string) => { for (const k of Array.from(keys)) out.set(k, { held: reason }) }

  if (!open(locationUuid)) return 'not_ready'
  const { data: loc, error: locErr } = await db.from('locations')
    .select('id, location_id, mailchimp_connected, mailchimp_access_token, mailchimp_server_prefix, mailchimp_list_id, mailchimp_sync_live, mailchimp_first_sync_at')
    .eq('id', locationUuid).maybeSingle()
  if (locErr) { holdAll(changedKeys, 'mailchimp_unreadable'); return out }
  if (!locationReady(loc, open)) return 'not_ready'
  const token = String(loc.mailchimp_access_token)
  const prefix = String(loc.mailchimp_server_prefix)
  const listId = String(loc.mailchimp_list_id)
  const base = apiBase(prefix)
  const clean = (t: unknown) => scrub(String(t ?? ''), token)
  const stampIso = () => new Date(now()).toISOString()

  // Every contact these changes touch: each record's address now, and the
  // address Bee Hub last sent it under (an email change, a transfer away).
  const changedLeads = changedKeys.filter((k) => k.startsWith('lead:')).map((k) => k.slice(5))
  const changedPartners = changedKeys.filter((k) => k.startsWith('partner:')).map((k) => k.slice(8))
  const emails = new Set<string>()
  const readEmails = async (table: 'leads' | 'partners', ids: string[], locCol: string) => {
    for (let i = 0; i < ids.length; i += 200) {
      const { data, error } = await db.from(table).select(`id, email, ${locCol}`).in('id', ids.slice(i, i + 200))
      if (error) throw new Error(`${table} read failed: ${error.message}`)
      for (const r of data || []) if (r[locCol] === locationUuid) { const k = emailKey(r.email); if (k) emails.add(k) }
    }
  }
  try {
    await readEmails('leads', changedLeads, 'location_uuid')
    await readEmails('partners', changedPartners, 'location_id')
  } catch { holdAll(changedKeys, 'mailchimp_unreadable'); return out }
  for (const k of changedKeys) for (const s of sentByRecord.get(k) || []) if (s.location_id === locationUuid && s.list_id === listId) emails.add(s.email_key)
  const emailList = Array.from(emails)

  // Everyone at this location with one of those addresses, and what was last sent.
  const recordKeys = new Set<string>(changedKeys)
  const sentByEmail = new Map<string, SentRow>()
  for (let i = 0; i < emailList.length; i += 200) {
    const chunk = emailList.slice(i, i + 200)
    const [rf, st] = await Promise.all([
      db.rpc('mailchimp_records_for', { p_location: locationUuid, p_keys: chunk }),
      db.from('mailchimp_sent').select('*').eq('list_id', listId).in('email_key', chunk),
    ])
    if (rf.error || st.error) { holdAll(changedKeys, 'mailchimp_unreadable'); return out }
    for (const r of rf.data || []) recordKeys.add(rkey(r.kind, r.record_id))
    for (const s of st.data || []) sentByEmail.set(s.email_key, s)
  }
  const allLeadIds = Array.from(recordKeys).filter((k) => k.startsWith('lead:')).map((k) => k.slice(5))
  const allPartnerIds = Array.from(recordKeys).filter((k) => k.startsWith('partner:')).map((k) => k.slice(8))

  // What each record wants.
  const wants = new Map<string, RecordWant & { email: string | null }>()
  const leadRows: Record<string, any> = {}
  try {
    const facts = await loadRowsAndTagsWithStatus(db, allLeadIds, now())
    const lastReason = new Map<string, { at: string; reason: string | null }>()
    for (let i = 0; i < allLeadIds.length; i += 200) {
      const { data: cards, error } = await db.from('engagements').select('client_id, closed_reason, closed_at').in('client_id', allLeadIds.slice(i, i + 200)).not('closed_at', 'is', null)
      if (error) throw new Error(error.message)
      for (const c of cards || []) { const was = lastReason.get(c.client_id); if (!was || c.closed_at > was.at) lastReason.set(c.client_id, { at: c.closed_at, reason: c.closed_reason ?? null }) }
    }
    const leadEmails = allLeadIds.map((id) => facts.rowsById[id]?.email).filter(Boolean)
    const probe = await db.from('marketing_unsubscribes').select('email_normalized', { count: 'exact', head: true })
    if (probe?.error) throw new Error('no-marketing list unreadable')
    const saidNo = leadEmails.length ? await saidNoOf(leadEmails) : new Set<string>()
    const refusals = await loadRefusals(locationUuid, { db })
    for (const id of allLeadIds) {
      const row = facts.rowsById[id]
      const key = rkey('lead', id)
      const k = emailKey(row?.email)
      leadRows[id] = row
      if (!row) { wants.set(key, { key, state: 'out', why: 'deleted', email: null }); continue }
      if (row.location_uuid !== locationUuid) { wants.set(key, { key, state: 'out', why: 'moved_away', email: null }); continue }
      if (row.mailchimp_choice === 'out') { wants.set(key, { key, state: 'skip', why: 'icon_greyed', email: k }); continue }
      const status = facts.statusById[id]
      const reason = lastReason.get(id)?.reason
      const gone = !k || row.is_junk === true || !!row.archived_at || !!(reason && DUPLICATE_REASONS.includes(reason))
      if (gone) { wants.set(key, { key, state: 'out', why: !k ? 'no_email' : row.is_junk === true ? 'recycle_bin' : row.archived_at ? 'archived' : 'duplicate_or_junk', email: k }); continue }
      if (!status || status === 'New' || status === 'Attempting') { wants.set(key, { key, state: 'leave', why: 'still_in_inbox', email: k }); continue }
      if (refusals.ok && isHeld(refusals.byKey.get(k))) { wants.set(key, { key, state: 'leave', why: 'address_refused', email: k }); continue }
      if (row.marketing_opt_out === true || row.marketing_unsubscribed_at || saidNo.has(k)) { wants.set(key, { key, state: 'no', why: 'said_no', email: k }); continue }
      const st = facts.statusTagsById[id]
      const [fn, ln] = row.first_name || row.last_name ? [String(row.first_name || ''), String(row.last_name || '')] : splitName(row.name)
      wants.set(key, { key, email: k, state: 'in', kind: 'lead', fname: fn, lname: ln, createdAt: String(row.created_at || ''), buyer: st?.buyer || 'Bee Hub: Never', stage: st?.stage ?? null, own: st?.own || [], restore: BEE_HUB_ARCHIVED.has(String(row.mailchimp_status || '')) })
    }
    // A partner is never sent before the full read of old unsubscribes is done
    // for this audience (the same hold as a lead's first sync). Unreadable is not done.
    const historyDone = allPartnerIds.length ? (await (deps.historyStateImpl || saidNoHistoryState)(db, locationUuid)) === 'done' : true
    for (let i = 0; i < allPartnerIds.length; i += 200) {
      const { data, error } = await db.from('partners').select('id, location_id, email, name, first_name, last_name, network_types, deleted_at, created_at').in('id', allPartnerIds.slice(i, i + 200))
      if (error) throw new Error(error.message)
      const found = new Set<string>()
      for (const p of data || []) {
        found.add(p.id)
        const key = rkey('partner', p.id)
        const k = emailKey(p.email)
        if (p.location_id !== locationUuid || p.deleted_at || !k) { wants.set(key, { key, state: 'out', why: p.location_id !== locationUuid ? 'moved_away' : p.deleted_at ? 'deleted' : 'no_email', email: k }); continue }
        if (!historyDone) { wants.set(key, { key, state: 'hold', reason: 'said_no_read_pending', why: 'said_no_read_pending', email: k }); continue }
        const block = await blockOf(db, p.id)
        if (block === 'check_failed') { wants.set(key, { key, state: 'hold', reason: 'mailchimp_unreadable', why: 'partner_check_failed', email: k }); continue }
        if (block === 'unsubscribed' || block === 'address_unsubscribed') { wants.set(key, { key, state: 'no', why: 'said_no', email: k }); continue }
        if (block) { wants.set(key, { key, state: 'out', why: block, email: k }); continue }
        const [fn, ln] = p.first_name || p.last_name ? [String(p.first_name || ''), String(p.last_name || '')] : splitName(p.name)
        wants.set(key, { key, email: k, state: 'in', kind: 'partner', fname: fn, lname: ln, createdAt: String(p.created_at || ''), tags: partnerTags(p.network_types) })
      }
      for (const id of allPartnerIds.slice(i, i + 200)) if (!found.has(id)) wants.set(rkey('partner', id), { key: rkey('partner', id), state: 'out', why: 'deleted', email: null })
    }
  } catch { holdAll(changedKeys, 'mailchimp_unreadable'); return out }

  // Group into contacts; the records a contact came from (now, and as last sent).
  const membersOf = new Map<string, string[]>()
  for (const [key, w] of Array.from(wants.entries())) if (w.email && emails.has(w.email)) (membersOf.get(w.email) || membersOf.set(w.email, []).get(w.email)!).push(key)
  for (const e of emailList) if (!membersOf.has(e)) membersOf.set(e, [])
  const keysOfMember = (e: string) => Array.from(new Set([...(membersOf.get(e) || []), ...((sentByEmail.get(e)?.records) || [])]))

  // Owner-made tags named like an old status tag are never cleared.
  const { data: lk } = await db.from('lookups').select('label, location_id').eq('category', TAG_CATEGORY)
  const ownerNames = new Set<string>((lk || []).filter((t: any) => !t.location_id || t.location_id === locationUuid).map((t: any) => lc(String(t.label || ''))))
  const oldTags = OLD_STATUS_TAGS.filter((t) => !ownerNames.has(lc(t)))

  type Item = { email: string; want: MemberWant; sent: SentRow | null; plan: Plan; renameFrom?: string }
  const items: Item[] = []
  for (const e of emailList) {
    const want = mergeMember((membersOf.get(e) || []).map((k) => wants.get(k)!).filter(Boolean))
    const sent = sentByEmail.get(e) || null
    items.push({ email: e, want, sent, plan: planMember(want, sent, oldTags) })
  }

  // An email change: the old contact has nobody left, the new one is new, and
  // one record moved between them → change the address in Mailchimp.
  for (const it of items) {
    if (it.plan.kind !== 'in' || it.plan.add !== 'new' || it.sent) continue
    const from = items.find((o) => o.plan.kind === 'archive' && o.sent && (membersOf.get(it.email) || []).some((k) => o.sent!.records.includes(k)))
    if (!from) continue
    it.renameFrom = from.email
    it.sent = { ...from.sent!, email_key: it.email }
    it.plan = planMember(it.want, it.sent, [])
    if (it.plan.kind === 'none') it.plan = { kind: 'in', add: null, names: null, tagAdds: [], tagRemoves: [], oldRemoves: [] }
    from.plan = { kind: 'none' }
  }

  for (const it of items) if (it.plan.kind === 'hold') for (const k of keysOfMember(it.email)) out.set(k, { held: it.plan.reason })
  const work = items.filter((it) => it.plan.kind !== 'none' && it.plan.kind !== 'hold')
  const preview = (line: PreviewLine) => { report.preview?.push(line) }
  if (deps.dryRun) for (const it of items) if (it.plan.kind === 'hold') preview({ email: it.email, records: keysOfMember(it.email), action: 'held', held: it.plan.reason })
  // Every changed record a dry run does not list gets its own line saying why
  // (Kevin, 2026-12-10: "73 due, 37 listed" must add up, record by record).
  const accountForTheRest = () => {
    if (!deps.dryRun) return
    const listed = new Set((report.preview || []).flatMap((l) => l.records))
    for (const key of changedKeys) {
      if (listed.has(key)) continue
      const w = wants.get(key) as any
      const it = items.find((x) => keysOfMember(x.email).includes(key))
      let why: string = w?.why || 'up_to_date'
      if (w?.state === 'in') why = it?.want.action === 'skip' ? 'shares_address_left_alone' : 'up_to_date'
      else if (w?.state === 'no') why = 'already_unsubscribed'
      else if (w?.state === 'out' && !it?.sent) why = `${why}_never_sent`
      report.notListed?.push({ record: key, email: w?.email ?? null, why, words: notListedWords(why) })
    }
  }
  if (!work.length) { accountForTheRest(); return out }

  // THE JOURNEY CHECK, fresh, right before this location's sends.
  const readNow = () => flowsOf({ token, serverPrefix: prefix, listId, fetchImpl: doFetch, sleep })
  const flows = await readNow()
  if (!flows.ok) {
    if (deps.dryRun) { report.journeys = { readable: false, signupLive: [], tagLive: [], otherLive: [] }; for (const it of work) preview({ email: it.email, records: keysOfMember(it.email), action: 'held', held: 'mailchimp_unreadable' }); accountForTheRest() }
    for (const it of work) for (const k of keysOfMember(it.email)) out.set(k, { held: 'mailchimp_unreadable' }); return out
  }
  const signupLive = flows.mustPause.length > 0
  const liveTag = new Set(flows.tagFlows.map((f) => lc(String(f.tag || ''))).filter(Boolean))
  for (const c of flows.kevinConditional || []) liveTag.add(lc(c.tag))
  const otherLive = flows.flows.some((f) => f.live && f.start === 'other')

  // THE DRY RUN stops here: what each contact would get, asked of Mailchimp
  // with GETs only (is the address there now, and in what state). Nothing written.
  if (deps.dryRun) {
    report.journeys = { readable: true, signupLive: flows.mustPause.map((f) => f.name), tagLive: Array.from(liveTag), otherLive: flows.flows.filter((f) => f.live && f.start === 'other').map((f) => f.name) }
    for (const it of work) {
      const records = keysOfMember(it.email)
      const p = it.plan
      if (p.kind === 'archive') { preview({ email: it.email, records, action: 'archive' }); continue }
      if (p.kind === 'unsubscribe') {
        const look = await mcGetStatus(doFetch, sleep, token, `${base}lists/${encodeURIComponent(listId)}/members/${memberHash(it.email)}?fields=status`)
        const there = look === 'unreadable' ? 'unreadable' : look === 'absent' ? 'not there' : look.status
        const action: PreviewLine['action'] = look === 'unreadable' ? 'held' : (there === 'subscribed' || there === 'pending') ? 'unsubscribe' : 'nothing_to_do'
        preview({ email: it.email, records, action, inMailchimpNow: there, ...(look === 'unreadable' ? { held: 'mailchimp_unreadable' } : {}) })
        continue
      }
      if (p.kind !== 'in') continue
      const look = await mcGetStatus(doFetch, sleep, token, `${base}lists/${encodeURIComponent(listId)}/members/${memberHash(it.renameFrom || it.email)}?fields=status`)
      const there = look === 'unreadable' ? 'unreadable' : look === 'absent' ? 'not there' : look.status
      const tagAdds = otherLive ? [] : p.tagAdds.filter((t) => !liveTag.has(lc(t)))
      const tagsHeld = otherLive ? p.tagAdds : p.tagAdds.filter((t) => liveTag.has(lc(t)))
      const tagRemoves = otherLive ? [] : [...p.tagRemoves, ...p.oldRemoves]
      let action: PreviewLine['action'] = it.renameFrom ? 'email_change' : p.add === 'new' ? 'add' : p.add === 'restore' ? 'put_back' : 'update'
      let held: string | undefined
      if (p.add && signupLive) { action = 'held'; held = 'signup_flows_live' }
      else if (look === 'unreadable') { action = 'held'; held = 'mailchimp_unreadable' }
      else if (p.add === 'new' && there === 'archived') action = 'left_alone'
      else if (p.add === 'new' && there !== 'not there') action = 'already_there'
      else if (p.add === 'restore' && there !== 'archived') action = there === 'not there' ? 'add' : 'already_there'
      preview({ email: it.email, records, action, inMailchimpNow: there, names: p.add === 'new' ? { FNAME: (it.want as any).fname, LNAME: (it.want as any).lname } : p.names, tagAdds, tagRemoves, tagsHeld, ...(held ? { held } : {}), ...(it.renameFrom ? { renameFrom: it.renameFrom } : {}) })
    }
    accountForTheRest()
    return out
  }

  const hold = (it: Item, reason: string) => { for (const k of keysOfMember(it.email)) out.set(k, { held: reason }) }
  const heldNow = (it: Item) => keysOfMember(it.email).some((k) => !!out.get(k)?.held)
  const touched = new Set<string>()
  const newSent = new Map<string, SentRow>()
  const baseSent = (it: Item): SentRow => it.sent ? { ...it.sent } : { location_id: locationUuid, list_id: listId, email_key: it.email, records: [], fname: null, lname: null, status: 'absent', tags: [] }
  const recordsNow = (it: Item) => (membersOf.get(it.email) || []).filter((k) => wants.get(k)?.state !== 'out')

  // Archive (nobody left), unsubscribe (someone said no), rename (email change).
  for (const it of work) {
    const hash = memberHash(it.renameFrom || it.email)
    if (it.plan.kind === 'archive') {
      const r = await archiveMember({ doFetch, sleep, token, base, listId, hash })
      if (!r.ok && r.status !== 404) { hold(it, 'failed'); continue }
      report.archived++; touched.add(it.email)
      newSent.set(it.email, { ...baseSent(it), status: 'archived' })
      const binned = (it.sent?.records || []).filter((k) => k.startsWith('lead:')).map((k) => k.slice(5)).filter((id) => leadRows[id] && leadRows[id].location_uuid === locationUuid)
      if (binned.length) await db.from('leads').update({ mailchimp_status: 'archived_by_bee_hub', updated_at: stampIso() }).in('id', binned)
    } else if (it.plan.kind === 'unsubscribe') {
      // Asked first: only someone Mailchimp has as subscribed is changed.
      // Already unsubscribed, cleaned, archived, or not there → nothing is
      // written (Kevin, 2026-12-10: never act on what Mailchimp already shows).
      const look = await mcGetStatus(doFetch, sleep, token, `${base}lists/${encodeURIComponent(listId)}/members/${hash}?fields=status`)
      if (look === 'unreadable') { hold(it, 'mailchimp_unreadable'); continue }
      if (look === 'absent' || (look.status !== 'subscribed' && look.status !== 'pending')) {
        newSent.set(it.email, { ...baseSent(it), records: recordsNow(it), status: look === 'absent' ? 'absent' : 'unsubscribed' })
        continue
      }
      const r = await mcPatch(doFetch, sleep, token, `${base}lists/${encodeURIComponent(listId)}/members/${hash}`, { status: 'unsubscribed' })
      if (!r.ok && !/http 404/.test(r.detail)) { hold(it, 'failed'); continue }
      if (r.ok) { report.unsubscribed++; touched.add(it.email) }
      newSent.set(it.email, { ...baseSent(it), records: recordsNow(it), status: r.ok ? 'unsubscribed' : 'absent' })
    } else if (it.renameFrom) {
      const p = it.plan as Extract<Plan, { kind: 'in' }>
      const r = await mcPatch(doFetch, sleep, token, `${base}lists/${encodeURIComponent(listId)}/members/${hash}`, { email_address: it.email, ...(p.names ? { merge_fields: p.names } : {}) })
      if (!r.ok) {
        // Mailchimp would not change the address (the new one is already
        // there, most often): archive the old contact and add the new one.
        const a = await archiveMember({ doFetch, sleep, token, base, listId, hash })
        if (!a.ok && a.status !== 404) { hold(it, 'failed'); continue }
        newSent.set(it.renameFrom, { ...it.sent!, email_key: it.renameFrom, status: 'archived' })
        it.sent = null
        it.plan = planMember(it.want, null, oldTags)
        it.renameFrom = undefined
      } else {
        report.updated++; touched.add(it.email)
        newSent.set(it.renameFrom, { ...it.sent!, email_key: it.renameFrom, status: 'archived', records: [] })
        if (p.names) it.plan = { ...p, names: null }
        it.sent = { ...it.sent!, fname: p.names?.FNAME ?? it.sent!.fname, lname: p.names?.LNAME ?? it.sent!.lname }
      }
    }
  }

  // Adds and put-backs: never while a sign-up journey is live.
  const inItems = work.filter((it) => it.plan.kind === 'in' && !heldNow(it)) as Array<Item & { plan: Extract<Plan, { kind: 'in' }> }>
  const adding = inItems.filter((it) => it.plan.add)
  if (adding.length && signupLive) for (const it of adding) hold(it, 'signup_flows_live')
  const ready = inItems.filter((it) => !heldNow(it))
  const exists = new Set<string>()
  const toAdd = ready.filter((it) => it.plan.add === 'new')
  if (toAdd.length) {
    const archived = await readArchivedKeys({ base, listId, token, doFetch, sleep })
    if (!archived.ok) { for (const it of toAdd) hold(it, 'mailchimp_unreadable') }
    else {
      const go = toAdd.filter((it) => {
        if (!archived.keys.has(it.email)) return true
        // Archived in Mailchimp by someone other than Bee Hub: left as it is.
        newSent.set(it.email, { ...baseSent(it), records: recordsNow(it), status: 'archived' })
        it.plan = { ...it.plan, add: null, tagAdds: [], tagRemoves: [], oldRemoves: [], names: null }
        return false
      })
      for (let i = 0; i < go.length; i += BATCH_SIZE) {
        const chunk = go.slice(i, i + BATCH_SIZE)
        const r = await mcWrite(doFetch, sleep, token, 'POST', `${base}lists/${encodeURIComponent(listId)}`, {
          members: chunk.map((it) => ({ email_address: it.email, status: 'subscribed', merge_fields: { FNAME: (it.want as any).fname || '', LNAME: (it.want as any).lname || '' } })),
          update_existing: false,
        })
        if (!r.ok) { for (const it of chunk) hold(it, 'failed'); continue }
        if (Number(r.body?.total_updated || 0) > 0 || (r.body?.updated_members || []).length) { report.stopped = 'mailchimp_reported_an_update'; for (const it of chunk) hold(it, 'failed'); break }
        const added = new Set<string>((r.body?.new_members || []).map((m: any) => emailKey(m?.email_address)).filter(Boolean))
        const errs = new Map<string, any>((r.body?.errors || []).map((e: any) => [emailKey(e?.email_address), e]))
        for (const it of chunk) {
          if (added.has(it.email)) { report.added++; touched.add(it.email); continue }
          const e = errs.get(it.email)
          if (!e) { hold(it, 'failed'); continue } // no clear answer: tried again next run
          if (e.error_code === 'ERROR_CONTACT_EXISTS') {
            // Already in Mailchimp: never re-added. Their name and tags still
            // go through (Kevin: updates to people already there).
            exists.add(it.email)
            it.plan = { ...it.plan, add: null, names: (it.want as any).fname || (it.want as any).lname ? { ...((it.want as any).fname ? { FNAME: (it.want as any).fname } : {}), ...((it.want as any).lname ? { LNAME: (it.want as any).lname } : {}) } : null }
            continue
          }
          const text = clean(e?.error || e?.error_code || 'refused')
          const kind = classifyRefusal(e?.error_code, e?.error)
          report.refused++
          if (kind === 'said_no') await recordSaidNo(locationUuid, listId, it.email, text, { db })
          else await recordRefusal(locationUuid, it.email, { kind: kind === 'invalid' ? 'invalid' : 'temporary', code: e?.error_code ? String(e.error_code) : null, text }, stampIso(), undefined, { db })
          const leadIds = (membersOf.get(it.email) || []).filter((k) => k.startsWith('lead:')).map((k) => k.slice(5))
          if (leadIds.length) await db.from('leads').update({ mailchimp_sync_error: (kind === 'said_no' ? `said_no_in_mailchimp: ${text}` : text).slice(0, 500), updated_at: stampIso() }).in('id', leadIds)
          it.plan = { ...it.plan, add: null, names: null, tagAdds: [], tagRemoves: [], oldRemoves: [] }
          newSent.set(it.email, { ...baseSent(it), records: recordsNow(it), status: 'absent' })
        }
      }
    }
  }
  for (const it of ready.filter((x) => x.plan.add === 'restore')) {
    // Only someone Mailchimp really has archived is put back; asked first, so
    // an unsubscribed contact is never subscribed again.
    const look = await mcGetStatus(doFetch, sleep, token, `${base}lists/${encodeURIComponent(listId)}/members/${memberHash(it.email)}?fields=status`)
    if (look === 'unreadable') { hold(it, 'mailchimp_unreadable'); continue }
    if (look === 'absent') {
      const r = await mcWrite(doFetch, sleep, token, 'POST', `${base}lists/${encodeURIComponent(listId)}`, { members: [{ email_address: it.email, status: 'subscribed', merge_fields: { FNAME: (it.want as any).fname || '', LNAME: (it.want as any).lname || '' } }], update_existing: false })
      if (!r.ok || !(r.body?.new_members || []).length) { hold(it, 'failed'); continue }
      report.added++; touched.add(it.email); it.plan = { ...it.plan, names: null }; continue
    }
    if (look.status !== 'archived') { exists.add(it.email); continue }
    const r = await restoreArchivedMember({ doFetch, sleep, token, base, listId, email: it.email })
    if (!r.ok) { hold(it, 'failed'); continue }
    report.restored++; touched.add(it.email)
  }

  // Names for people already there.
  for (const it of ready) {
    if (!it.plan.names || it.plan.add === 'new' || heldNow(it)) continue
    const r = await mcPatch(doFetch, sleep, token, `${base}lists/${encodeURIComponent(listId)}/members/${memberHash(it.email)}`, { merge_fields: it.plan.names })
    if (!r.ok) { if (/http 404/.test(r.detail)) continue; hold(it, 'failed'); continue }
    report.updated++; touched.add(it.email)
  }

  // Tags, one by one, grouped per tag (500 people per call). Flows read again.
  const tagged = ready.filter((it) => !keysOfMember(it.email).some((k) => out.get(k)?.held))
  const heldTags = new Map<string, string[]>()
  const adds = new Map<string, string[]>(); const removes = new Map<string, string[]>(); const oldGone = new Map<string, string[]>()
  const tagsBlocked = new Set<string>()
  for (const it of tagged) {
    const changes = it.plan.tagAdds.length + it.plan.tagRemoves.length + it.plan.oldRemoves.length
    // A live journey that starts on something Bee Hub can't name: no tag is
    // added or removed here at all (a tag change could be what starts it).
    if (otherLive) { if (changes) tagsBlocked.add(it.email); continue }
    for (const t of it.plan.tagAdds) {
      if (liveTag.has(lc(t))) { (heldTags.get(it.email) || heldTags.set(it.email, []).get(it.email)!).push(t); continue }
      ;(adds.get(t) || adds.set(t, []).get(t)!).push(it.email)
    }
    for (const t of it.plan.tagRemoves) (removes.get(t) || removes.set(t, []).get(t)!).push(it.email)
    for (const t of it.plan.oldRemoves) (oldGone.get(t) || oldGone.set(t, []).get(t)!).push(it.email)
  }
  const tagFail = new Set<string>()
  if (adds.size || removes.size || oldGone.size) {
    const again = await readNow()
    if (!again.ok || again.fingerprint !== flows.fingerprint) {
      for (const it of tagged) if (it.plan.tagAdds.length || it.plan.tagRemoves.length || it.plan.oldRemoves.length) tagFail.add(it.email)
    } else {
      const seg = new SegmentCache({ base, listId, token, doFetch, sleep })
      for (const [t, list] of Array.from(adds.entries())) { const r = await seg.addMembers(t, list); if (!r.ok) list.forEach((e) => tagFail.add(e)); else report.tagsAdded += list.length }
      for (const [t, list] of Array.from(removes.entries())) { const r = await seg.removeMembers(t, list); if (!r.ok) list.forEach((e) => tagFail.add(e)); else report.tagsRemoved += list.length }
      for (const [t, list] of Array.from(oldGone.entries())) { const r = await seg.removeMembers(t, list, true); if (!r.ok) list.forEach((e) => tagFail.add(e)) }
    }
  }
  for (const e of Array.from(tagFail)) { const it = tagged.find((x) => x.email === e); if (it) hold(it, 'failed') }
  for (const e of Array.from(tagsBlocked)) { const it = tagged.find((x) => x.email === e); if (it) hold(it, 'tag_starts_a_live_journey') }
  for (const [e, ts] of Array.from(heldTags.entries())) { report.tagsHeld.push(...ts); const it = tagged.find((x) => x.email === e); if (it) hold(it, 'tag_starts_a_live_journey') }
  report.tagsHeld = dedupe(report.tagsHeld)

  // What Mailchimp now has, as Bee Hub knows it.
  for (const it of ready) {
    const held = keysOfMember(it.email).some((k) => out.get(k)?.held)
    if (held && !touched.has(it.email) && !exists.has(it.email)) continue
    const want = it.want as Extract<MemberWant, { action: 'in' }>
    const prev = baseSent(it)
    const heldSet = new Set((heldTags.get(it.email) || []).map(lc))
    const tagsNow = tagFail.has(it.email) || tagsBlocked.has(it.email) ? prev.tags : dedupe([...prev.tags.filter((t) => want.tags.some((w) => lc(w) === lc(t))), ...want.tags.filter((t) => !heldSet.has(lc(t)))])
    if ((it.plan.tagAdds.length || it.plan.tagRemoves.length) && !tagFail.has(it.email) && !tagsBlocked.has(it.email)) touched.add(it.email)
    newSent.set(it.email, { ...prev, records: recordsNow(it), fname: want.fname || prev.fname, lname: want.lname || prev.lname, status: 'subscribed', tags: tagsNow })
  }
  for (const [e, s] of Array.from(newSent.entries())) {
    // sent_at moves only on a real send: it is what "Last synced" shows.
    const row = { ...s, sent_at: touched.has(e) ? stampIso() : (sentByEmail.get(e)?.sent_at ?? null) }
    const { error } = await db.from('mailchimp_sent').upsert(row, { onConflict: 'list_id,email_key' })
    if (error) for (const k of keysOfMember(e)) out.set(k, { held: 'failed' })
  }

  // Leads: the marks the screens read (Mailchimp icon, waiting list).
  for (const it of inItems) {
    const leadIds = (membersOf.get(it.email) || []).filter((k) => k.startsWith('lead:') && wants.get(k)?.state === 'in').map((k) => k.slice(5))
    if (!leadIds.length) continue
    const held = out.get(rkey('lead', leadIds[0]))?.held
    if (held) {
      for (const id of leadIds) {
        const prev = leadRows[id] || {}
        const m = markFor((held === 'tag_starts_a_live_journey' ? 'signup_flows_live' : held) as any, prev, now())
        if (m) await db.from('leads').update({ mailchimp_status: m.mailchimp_status, mailchimp_sync_error: m.mailchimp_sync_error, updated_at: stampIso() }).eq('id', id)
      }
      continue
    }
    if (newSent.get(it.email)?.status === 'archived' || newSent.get(it.email)?.status === 'absent') continue // the owner's archive, or refused: left as they are
    await db.from('leads').update({ ...(touched.has(it.email) ? { mailchimp_synced_at: stampIso() } : {}), mailchimp_status: exists.has(it.email) ? 'already_in_mailchimp' : 'subscribed', mailchimp_sync_error: null, updated_at: stampIso() }).in('id', leadIds)
    const refusals = it.plan.add === 'new' ? await loadRefusals(locationUuid, { db }) : null
    if (refusals?.ok && refusals.byKey.get(it.email)) await clearRefusal(locationUuid, it.email, { db })
  }
  return out
}

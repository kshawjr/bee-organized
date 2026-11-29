// lib/network/nurturing.ts
// ─────────────────────────────────────────────────────────────
// WHO IS NURTURING. This file is the rule, in one place. Every screen, route
// and proof reads it from here; nothing else decides.
//
// THE RULE (Kevin, 2026-11-28 night — replaces slice 7's rule of 2026-11-19
// and the FL-137/135 tick boxes): Nurturing is anyone with NOTHING IN PLAY.
// It is a live answer, worked out fresh every time; nobody is ever filed into
// it, and people come and go on their own as deals open and close.
//
// A person (a `leads` row) is Nurturing when ALL of these are true:
//   · not in the Recycle Bin (archived) and not junk;
//   · not a duplicate: their latest closed card was not closed as Junk Lead
//     or as a duplicate (DUPLICATE_REASONS);
//   · not still in the Inbox: an enquiry with none of the Inbox exits
//     (lib/enquiry-exit.ts — the SAME rule the Inbox and the auto-close read);
//   · no open card, at any stage (an engagement with closed_at empty);
//   · no active job: any job not completed, archived or deleted. "Needs
//     invoicing" (action_required) is active (Kevin, 2026-11-28);
//   · no quote out waiting for an answer (sent, awaiting response, changes
//     requested);
//   · no assessment booked (scheduled and not completed);
//   · not in the transfer queue (loc_other: unrouted people belong to no
//     owner yet). Test Location is IN (Kevin, 2026-11-28, so it can be tried).
//
// GONE (Kevin, 2026-11-28): the 30-day rule, the 90-day quiet rule, the
// never-had-a-job rule, and "Closed Won never goes to Nurturing". A past
// client whose job is finished IS Nurturing. A past client who asks for a new
// estimate drops off while that deal is open, and comes back when it is won
// or lost.
//
// Someone with no email and no phone STAYS IN, flagged "Needs contact info".
//
// THE DATES, for the "last quote or assessment" line and sort only (they no
// longer decide anything):
//   · assessment: the latest of completed_at, scheduled_at, created_at
//   · quote:      the latest of sent_at, created_at
//
// A READ rule. Nothing here writes. leads.stage, leads.client_status and
// leads.nurture_choice are never read (stale snapshots, and a dead column).
// ─────────────────────────────────────────────────────────────

import { enquiryState, WEBFORM_RESUBMISSION_LABEL } from '../enquiry-exit'

/** Locations nobody is Nurturing at, by slug (leads.location_id). */
export const NURTURING_EXCLUDED_LOCATIONS: readonly string[] = ['loc_other']
/** A job in any other status is active (in play). */
export const FINISHED_JOB_STATUSES: readonly string[] = ['completed', 'archived', 'deleted']
/** A quote in one of these is out, waiting for an answer. */
export const QUOTE_OUT_STATUSES: readonly string[] = ['sent', 'awaiting_response', 'changes_requested']
/** An assessment in this status, not completed, is booked. */
export const ASSESSMENT_BOOKED_STATUS = 'scheduled'
/** A latest closed card with one of these reasons marks a duplicate / junk person. */
export const DUPLICATE_REASONS: readonly string[] = ['Junk Lead', 'duplicate', 'duplicate_card']

export type NurtureLead = {
  id: string
  created_at: string | null
  archived_at?: string | null
  is_junk?: boolean | null
  email?: string | null
  phone?: string | null
  /** the slug; when given, an excluded location rules them out */
  location_id?: string | null
  /** for the Inbox test (lib/enquiry-exit.ts) */
  import_source?: string | null
  jobber_request_id?: string | null
  jobber_job_id?: string | null
}
export type NurtureAssessment = { lead_id: string | null; status?: string | null; completed_at?: string | null; scheduled_at?: string | null; created_at?: string | null }
export type NurtureQuote = { lead_id: string | null; status?: string | null; sent_at?: string | null; created_at?: string | null }
export type NurtureJob = { lead_id: string | null; status?: string | null; created_at?: string | null }
/** An engagement (a card). Open = closed_at is empty. */
export type NurtureCard = { client_id: string | null; closed_at?: string | null; stage?: string | null; closed_reason?: string | null }
/** The rest of what the Inbox test reads. */
export type NurtureInboxRows = {
  /** touchpoints labelled 'Webform resubmission' */
  resubmissions?: { lead_id: string | null; label?: string | null; occurred_at?: string | null }[]
  service_requests?: { lead_id: string | null; requested_at?: string | null; created_at?: string | null }[]
  /** lead ids with a Network MOVE (a partners row, is_customer not true) */
  networkMoved?: Iterable<string>
}

export type LastActivity = { at: string; kind: 'assessment' | 'quote' } | null

const t = (iso: string | null | undefined) => {
  if (!iso) return null
  const n = new Date(iso).getTime()
  return Number.isFinite(n) ? n : null
}
const latest = (...isos: (string | null | undefined)[]) => {
  let best: number | null = null
  let bestIso: string | null = null
  for (const iso of isos) {
    const n = t(iso)
    if (n !== null && (best === null || n > best)) { best = n; bestIso = iso as string }
  }
  return bestIso
}

/** The date an assessment counts from. */
export function assessmentAt(a: NurtureAssessment): string | null {
  return latest(a.completed_at, a.scheduled_at, a.created_at)
}
/** The date a quote counts from; a draft never counts. */
export function quoteAt(q: NurtureQuote): string | null {
  if (q.status === 'draft') return null
  return latest(q.sent_at, q.created_at)
}
/** In play: a job not completed, archived or deleted (needs invoicing is in play). */
export function jobIsActive(j: NurtureJob): boolean {
  return !FINISHED_JOB_STATUSES.includes(String(j.status ?? ''))
}
export function quoteIsOut(q: NurtureQuote): boolean {
  return QUOTE_OUT_STATUSES.includes(String(q.status ?? ''))
}
export function assessmentIsBooked(a: NurtureAssessment): boolean {
  return a.status === ASSESSMENT_BOOKED_STATUS && !a.completed_at
}
/** A card is open until it has a closed_at. */
export function cardIsOpen(c: NurtureCard): boolean {
  return !c.closed_at
}

export function needsContactInfo(lead: Pick<NurtureLead, 'email' | 'phone'>): boolean {
  return !String(lead.email ?? '').trim() && !String(lead.phone ?? '').trim()
}

/** Everyone's activity, folded once. */
export function foldActivity(assessments: NurtureAssessment[], quotes: NurtureQuote[], jobs: NurtureJob[], cards: NurtureCard[] = [], inbox: NurtureInboxRows = {}) {
  const openCard = new Set<string>()
  const activeJob = new Set<string>()
  const quoteOut = new Set<string>()
  const booked = new Set<string>()
  const lastClose = new Map<string, { ms: number; reason: string | null }>()
  const closedAts = new Map<string, string[]>()
  const workAts = new Map<string, string[]>()
  const resubAts = new Map<string, string[]>()
  const push = (m: Map<string, string[]>, id: string | null, at: string | null | undefined) => {
    if (!id || !at) return
    const xs = m.get(id)
    if (xs) xs.push(at); else m.set(id, [at])
  }
  for (const c of cards) {
    if (!c.client_id) continue
    if (cardIsOpen(c)) { openCard.add(c.client_id); continue }
    if (c.stage === 'Closed Won' || c.stage === 'Closed Lost') push(closedAts, c.client_id, c.closed_at)
    const ms = t(c.closed_at)
    const was = lastClose.get(c.client_id)
    if (ms !== null && (!was || ms > was.ms)) lastClose.set(c.client_id, { ms, reason: c.closed_reason ?? null })
  }
  const last = new Map<string, { at: string; ms: number; kind: 'assessment' | 'quote' }>()
  const put = (id: string | null, at: string | null, kind: 'assessment' | 'quote') => {
    if (!id || !at) return
    const ms = t(at)!
    const now = last.get(id)
    if (!now || ms > now.ms) last.set(id, { at, ms, kind })
  }
  for (const j of jobs) {
    if (!j.lead_id) continue
    if (jobIsActive(j)) activeJob.add(j.lead_id)
    push(workAts, j.lead_id, j.created_at)
  }
  for (const a of assessments) {
    put(a.lead_id, assessmentAt(a), 'assessment')
    if (a.lead_id && assessmentIsBooked(a)) booked.add(a.lead_id)
  }
  for (const q of quotes) {
    put(q.lead_id, quoteAt(q), 'quote')
    if (q.lead_id && quoteIsOut(q)) quoteOut.add(q.lead_id)
    push(workAts, q.lead_id, q.created_at)
  }
  for (const s of inbox.service_requests || []) push(workAts, s.lead_id, s.requested_at || s.created_at)
  for (const r of inbox.resubmissions || []) if (!r.label || r.label === WEBFORM_RESUBMISSION_LABEL) push(resubAts, r.lead_id, r.occurred_at)
  const networkMoved = new Set<string>(Array.from(inbox.networkMoved || []).map(String))
  return { openCard, activeJob, quoteOut, booked, lastClose, closedAts, workAts, resubAts, networkMoved, last }
}
export type FoldedActivity = ReturnType<typeof foldActivity>

/** Still in the Inbox: an open enquiry, by the Inbox's own rule (lib/enquiry-exit.ts). */
export function stillInInbox(lead: NurtureLead, a: FoldedActivity): boolean {
  return enquiryState({
    createdAt: lead.created_at,
    importSource: lead.import_source ?? null,
    jobberRequestId: lead.jobber_request_id ?? null,
    jobberJobId: lead.jobber_job_id ?? null,
    resubmissionAts: a.resubAts.get(lead.id) || [],
    reachOutAts: [],
    jobberWorkAts: a.workAts.get(lead.id) || [],
    networkMoved: a.networkMoved.has(lead.id),
    closedAts: a.closedAts.get(lead.id) || [],
    isJunk: lead.is_junk ?? false,
    email: lead.email ?? null,
    phone: lead.phone ?? null,
  }).open
}

export type NurtureWhyNot = 'excluded_location' | 'archived' | 'junk' | 'duplicate' | 'in_inbox' | 'open_card' | 'active_job' | 'quote_out' | 'assessment_booked'

export type NurtureVerdict = {
  nurturing: boolean
  /** Why not, when nurturing is false. */
  why: NurtureWhyNot | null
  needsContactInfo: boolean
  lastActivity: LastActivity
}

/** THE RULE, for one person. */
export function nurturingVerdict(lead: NurtureLead, activity: FoldedActivity): NurtureVerdict {
  const l = activity.last.get(lead.id)
  const lastActivity: LastActivity = l ? { at: l.at, kind: l.kind } : null
  const base = { needsContactInfo: needsContactInfo(lead), lastActivity }
  const no = (why: NurtureWhyNot): NurtureVerdict => ({ nurturing: false, why, ...base })
  if (lead.location_id && NURTURING_EXCLUDED_LOCATIONS.includes(lead.location_id)) return no('excluded_location')
  if (lead.archived_at) return no('archived')
  if (lead.is_junk === true) return no('junk')
  const lc = activity.lastClose.get(lead.id)
  if (lc && lc.reason && DUPLICATE_REASONS.includes(lc.reason)) return no('duplicate')
  if (stillInInbox(lead, activity)) return no('in_inbox')
  if (activity.openCard.has(lead.id)) return no('open_card')
  if (activity.activeJob.has(lead.id)) return no('active_job')
  if (activity.quoteOut.has(lead.id)) return no('quote_out')
  if (activity.booked.has(lead.id)) return no('assessment_booked')
  return { nurturing: true, why: null, ...base }
}

const list = (xs: readonly string[]) => xs.map((x) => `'${x.replace(/'/g, "''")}'`).join(', ')

/**
 * THE SAME RULE IN SQL. Used by the proof that code and SQL agree on every
 * location, and as the record of what the count means. One row per
 * Nurturing person. Read-only: a SELECT, nothing else.
 */
export function nurturingSql(nowSql = 'now()') {
  void nowSql // the rule no longer has a clock; kept so callers need not change
  return `with r as (select lead_id, max(occurred_at) t, count(*) n from touchpoints where label = '${WEBFORM_RESUBMISSION_LABEL}' group by 1),
f as (select l.*, greatest(l.created_at, r.t) - interval '60 seconds' as since, (r.n is not null) as resub
  from leads l left join r on r.lead_id = l.id)
select f.id, f.location_id, f.location_uuid,
  (coalesce(btrim(f.email),'') = '' and coalesce(btrim(f.phone),'') = '') as needs_contact_info
from f
where f.archived_at is null
  and f.is_junk is not true
  and f.location_id not in (${list(NURTURING_EXCLUDED_LOCATIONS)})
  and coalesce((select e.closed_reason from engagements e where e.client_id = f.id and e.closed_at is not null order by e.closed_at desc limit 1) not in (${list(DUPLICATE_REASONS)}), true)
  and not ((f.import_source = 'manual' or f.resub) and f.created_at is not null and not (
    exists (select 1 from service_requests s where s.lead_id = f.id and coalesce(s.requested_at, s.created_at) >= f.since)
    or exists (select 1 from quotes q where q.lead_id = f.id and q.created_at >= f.since)
    or exists (select 1 from jobs j where j.lead_id = f.id and j.created_at >= f.since)
    or (not f.resub and (f.jobber_request_id is not null or f.jobber_job_id is not null))
    or exists (select 1 from partners p where p.customer_lead_id::text = f.id::text and p.is_customer is not true and p.deleted_at is null)
    or exists (select 1 from engagements e where e.client_id = f.id and e.stage in ('Closed Won', 'Closed Lost') and e.closed_at >= f.since)))
  and not exists (select 1 from engagements e where e.client_id = f.id and e.closed_at is null)
  and not exists (select 1 from jobs j where j.lead_id = f.id and coalesce(j.status, '') not in (${list(FINISHED_JOB_STATUSES)}))
  and not exists (select 1 from quotes q where q.lead_id = f.id and q.status in (${list(QUOTE_OUT_STATUSES)}))
  and not exists (select 1 from assessments a where a.lead_id = f.id and a.status = '${ASSESSMENT_BOOKED_STATUS}' and a.completed_at is null)`
}

// ── The list: search, filter, sort, page. Pure. ──────────────

export type NurtureRow = {
  id: string
  name: string
  email: string | null
  phone: string | null
  city: string | null
  zip: string | null
  createdAt: string
  needsContactInfo: boolean
  lastActivity: LastActivity
  /** said no to marketing (opted out or unsubscribed): left out of every action (slice 8) */
  noMarketing: boolean
  /** the Mailchimp icon (lib/mailchimp-icon.ts); Mailchimp only, never decides Nurturing */
  mailchimpChoice?: string | null
  mailchimpStatus?: string | null
}

export const NURTURE_SORTS = [
  { value: 'az', label: 'A–Z' },
  { value: 'newest', label: 'Recently added' },
  { value: 'oldest', label: 'Added longest ago' },
  { value: 'quoted', label: 'Most recent quote or assessment' },
] as const
export type NurtureSort = (typeof NURTURE_SORTS)[number]['value']
export const isNurtureSort = (s: unknown): s is NurtureSort => NURTURE_SORTS.some((o) => o.value === s)

const digits = (s: string) => s.replace(/\D/g, '')

export function searchNurture(rows: NurtureRow[], q: string): NurtureRow[] {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return rows
  return rows.filter((r) => {
    const hay = [r.name, r.email, r.phone, r.city, r.zip].filter(Boolean).join(' ').toLowerCase()
    const phone = digits(r.phone || '')
    return words.every((w) => hay.includes(w) || (/^[\d()+.-]+$/.test(w) && digits(w).length >= 3 && phone.includes(digits(w))))
  })
}

export function sortNurture(rows: NurtureRow[], sort: NurtureSort): NurtureRow[] {
  const byName = (a: NurtureRow, b: NurtureRow) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.id.localeCompare(b.id)
  const at = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : 0)
  const out = rows.slice()
  if (sort === 'newest') out.sort((a, b) => at(b.createdAt) - at(a.createdAt) || byName(a, b))
  else if (sort === 'oldest') out.sort((a, b) => at(a.createdAt) - at(b.createdAt) || byName(a, b))
  else if (sort === 'quoted') out.sort((a, b) => at(b.lastActivity?.at) - at(a.lastActivity?.at) || byName(a, b))
  else out.sort(byName)
  return out
}

/** Display name: never blank, so a row is always something to tap. */
// Some imported names carry stray punctuation at the ends (", Bernadette
// Gruszka", ". Openaker": seen on the first page of Philadelphia Suburbs),
// which sorted them to the top of A–Z and made initials like ",B". The
// list shows the name without it. Display only: nothing is written back.
const tidy = (x: unknown) => String(x ?? '').replace(/^[\s,.;:\-–—_'"`]+|[\s,.;:\-–—_'"`]+$/g, '').replace(/\s+/g, ' ')
export function nurtureName(l: { name?: string | null; first_name?: string | null; last_name?: string | null; email?: string | null; phone?: string | null }): string {
  const n = tidy(l.name) || [l.first_name, l.last_name].map(tidy).filter(Boolean).join(' ')
  return n || String(l.email ?? '').trim() || String(l.phone ?? '').trim() || 'No name'
}

/** "12 Elm St" + "Media, PA 19063", without saying the town or zip twice when the street line already holds them. */
export function addressLine(street: string | null, cityLine: string | null, zip: string | null = null): string | null {
  const s = String(street ?? '').trim()
  const c = String(cityLine ?? '').trim()
  if (!s) return c || null
  if (!c) return s
  const low = s.toLowerCase()
  const z = String(zip ?? '').trim()
  if ((z && low.includes(z.toLowerCase())) || low.includes(c.toLowerCase())) return s
  return `${s}, ${c}`
}

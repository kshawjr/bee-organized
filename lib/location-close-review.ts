// lib/location-close-review.ts
// ─────────────────────────────────────────────────────────────
// WHO IS ON A CLOSING LOCATION'S REVIEW LIST (FL-282, Kevin's rulings 8 Dec
// 2026). Reads only; the moves and closes are lib/location-close-batch.
//
// ON THE LIST — a person at the closing location whose open cards are ALL
// Request or Estimate. Those are leads the departing owner never started work
// on, so another location can take them.
//
// PINNED — a person with ANY open live-job card (Job in Progress, Final
// Processing) never moves, even with an estimate out as well. The departing
// owner keeps, finishes and invoices that work, and one person is never split
// across two locations. They are counted, not listed.
//
// EVERYONE ELSE — no open card (past clients, nurturing, closed lost,
// no-contact) and the Network & Partners list — is not read here at all. They
// stay with the closed location as history.
//
// An open card is an engagement with no closed_at. A stage this file does not
// know (a future one, or a Closed stage with no closed_at) is never movable.
// ─────────────────────────────────────────────────────────────

export const MOVABLE_STAGES: readonly string[] = ['Request', 'Estimate']
export const LIVE_JOB_STAGES: readonly string[] = ['Job in Progress', 'Final Processing']

export type ReviewPlace = 'on_list' | 'live_job' | 'not_movable' | 'no_open_card'

/** Where one person stands, from the stages of their OPEN cards. */
export function reviewPlaceOf(openStages: string[]): ReviewPlace {
  if (openStages.length === 0) return 'no_open_card'
  if (openStages.some((s) => LIVE_JOB_STAGES.includes(s))) return 'live_job'
  if (openStages.every((s) => MOVABLE_STAGES.includes(s))) return 'on_list'
  return 'not_movable'
}

export type ReviewCard = { id: string; stage: string; title: string | null; created_at: string | null }

export type ReviewPerson = {
  id: string
  name: string | null
  email: string | null
  phone: string | null
  city: string | null
  state: string | null
  zip: string | null
  project_type: string | null
  cards: ReviewCard[]
}

export type ReviewList = {
  people: ReviewPerson[]
  // Pinned by a live job: every person at the location with one.
  live_job_people: number
  // Of those, how many ALSO have a Request or Estimate open — the people the
  // "never split a person" rule keeps from the list.
  live_job_with_request_or_estimate: number
}

type Db = { from: (table: string) => any }

const PAGE = 1000
const ID_CHUNK = 200
const LEAD_COLS = 'id, name, email, phone, city, state, zip, project_type, location_uuid'
const CARD_COLS = 'id, client_id, stage, title, created_at, closed_at, location_uuid'

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n))
  return out
}

// Every open card at the location, then each person's whole set of open cards
// (any location), so a person is judged on everything they have open.
export async function loadReviewList(db: Db, loc: { id: string }): Promise<ReviewList> {
  const clientIds = new Set<string>()
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db
      .from('engagements')
      .select('client_id')
      .eq('location_uuid', loc.id)
      .is('closed_at', null)
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`engagements read failed: ${error.message}`)
    for (const r of (data || []) as any[]) if (r.client_id) clientIds.add(r.client_id)
    if (!data || data.length < PAGE) break
  }

  const leads = new Map<string, any>()
  const cardsOf = new Map<string, any[]>()
  for (const part of chunks(Array.from(clientIds), ID_CHUNK)) {
    const { data: ls, error: le } = await db.from('leads').select(LEAD_COLS).in('id', part).eq('location_uuid', loc.id)
    if (le) throw new Error(`leads read failed: ${le.message}`)
    for (const l of (ls || []) as any[]) leads.set(l.id, l)
    const { data: cs, error: ce } = await db.from('engagements').select(CARD_COLS).in('client_id', part).is('closed_at', null)
    if (ce) throw new Error(`engagements read failed: ${ce.message}`)
    for (const c of (cs || []) as any[]) (cardsOf.get(c.client_id) || cardsOf.set(c.client_id, []).get(c.client_id)!).push(c)
  }

  const people: ReviewPerson[] = []
  let liveJob = 0
  let liveJobWithRE = 0
  for (const [id, l] of Array.from(leads.entries())) {
    const cards = cardsOf.get(id) || []
    const place = reviewPlaceOf(cards.map((c) => String(c.stage)))
    if (place === 'live_job') {
      liveJob++
      if (cards.some((c) => MOVABLE_STAGES.includes(String(c.stage)))) liveJobWithRE++
      continue
    }
    if (place !== 'on_list') continue
    people.push({
      id,
      name: l.name ?? null,
      email: l.email ?? null,
      phone: l.phone ?? null,
      city: l.city ?? null,
      state: l.state ?? null,
      zip: l.zip ?? null,
      project_type: l.project_type ?? null,
      cards: cards
        .map((c) => ({ id: c.id, stage: String(c.stage), title: c.title ?? null, created_at: c.created_at ?? null }))
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))),
    })
  }
  people.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')) || a.id.localeCompare(b.id))
  return { people, live_job_people: liveJob, live_job_with_request_or_estimate: liveJobWithRE }
}

// ── The re-check at the moment of sending ─────────────────────
// The closing owner keeps their access during the review, so a card ticked on
// screen may have been closed, or moved on to a live job, since. Read fresh,
// one person at a time, right before that person's writes.

export type SkipReason = 'not_here' | 'no_open_card' | 'live_job' | 'not_movable' | 'changed_while_moving'

export type Recheck =
  | { ok: true; lead: any; cardIds: string[] }
  | { ok: false; reason: SkipReason; name: string | null }

export async function recheckPerson(db: Db, loc: { id: string }, leadId: string): Promise<Recheck> {
  const { data: lead, error } = await db.from('leads').select(LEAD_COLS + ', location_id, assigned_to').eq('id', leadId).maybeSingle()
  if (error) throw new Error(`lead read failed: ${error.message}`)
  if (!lead || lead.location_uuid !== loc.id) return { ok: false, reason: 'not_here', name: lead?.name ?? null }
  const { data: cards, error: ce } = await db.from('engagements').select('id, stage').eq('client_id', leadId).is('closed_at', null)
  if (ce) throw new Error(`engagements read failed: ${ce.message}`)
  const place = reviewPlaceOf(((cards || []) as any[]).map((c) => String(c.stage)))
  if (place !== 'on_list') return { ok: false, reason: place as SkipReason, name: lead.name ?? null }
  return { ok: true, lead, cardIds: ((cards || []) as any[]).map((c) => c.id) }
}

/** What the screen says for a skipped person. */
export function skipWords(reason: SkipReason, closingName: string): string {
  switch (reason) {
    case 'no_open_card': return 'Skipped: their card was closed after you ticked it. Nothing was moved or sent.'
    case 'live_job': return `Skipped: they now have a live job, so they stay with ${closingName}.`
    case 'not_movable': return 'Skipped: they have an open card that is not a request or estimate.'
    case 'not_here': return `Skipped: they are no longer at ${closingName}.`
    case 'changed_while_moving': return 'Skipped: their card changed while this batch ran. Nothing was moved; tick them again.'
  }
}

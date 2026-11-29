// lib/mailchimp-tag-refresh.ts
// ─────────────────────────────────────────────────────────────
// KEEP THE TWO STATUS TAGS CURRENT (Kevin, 2026-11-28 night: "build the tag
// refresh. Keep both tags current as people move, using the same lock that
// already holds a tag back when a live journey starts on it.")
//
// Once an hour, after the adds, for each location that may send (open before
// roll-out, connected, an audience, Kevin's switch on, set-up finished):
//
//   · WHO: people Bee Hub knows are in this audience (mailchimp_status
//     'subscribed' or 'already_in_mailchimp'), not in the Recycle Bin, not
//     junk, icon not greyed. Longest-unchecked first (mailchimp_synced_at),
//     REFRESH_BATCH at a time, so a big audience is walked over the hours.
//   · ONLY SUBSCRIBED CONTACTS are touched. Mailchimp is read first; an
//     unsubscribed, cleaned, archived or missing contact is left exactly as
//     it is.
//   · ONLY THE FIVE STATUS TAGS are ever added or removed: Client, Past
//     client, Never, Nurturing, Active (lib/mailchimp-status-tags.ts). Every
//     other tag on the contact — the owner's, the location's, the old
//     single-status tags like "New" — is never touched.
//   · THE LOCK, the same one the adds use (lib/mailchimp-flows.ts, read live
//     once per location per run): a tag that would START a live journey is
//     held back, not added, and tried again next hour. Removing a tag never
//     starts a "tag added" journey. Fail closed: if Mailchimp's flows can't be
//     read, nothing is changed; and while any live flow starts on something
//     Bee Hub can't name ("other": a segment, a date, a tag REMOVED…), no tag
//     is added or removed at that location at all, because a tag change could
//     be what starts it.
//   · THE OLD SINGLE-STATUS TAGS (Kevin, 2026-11-28): Bee Hub used to send ONE
//     status tag, from this exact list — New, Attempting, Nurturing, Active,
//     Client, Past, no_contact (every value components/hive/shared/
//     clientStatus.js ever returned, checked in git from 0f35def on), and the
//     plain two-tag names sent before the "Bee Hub: " prefix (Client, Past
//     client, Never, Nurturing, Active). OLD_STATUS_TAGS are removed ONCE per
//     contact (while it has no "Bee Hub: " tag yet), and only:
//       · spelled exactly as Bee Hub sent them (same capitals), and
//       · never when that name is one of the person's own Bee Hub tags,
//         project type or source (Bee Hub sends those too), and
//       · never anywhere while Bee Hub's own tag list (lookups, category
//         'tags') has a tag by that name, corporate or this location's —
//         then it is a tag an owner made, not a status.
//     Mailchimp itself does not record who made a tag: a tag an owner typed
//     in Mailchimp by hand with exactly one of these four names can't be told
//     apart, and would be cleared.
//   · Two Bee Hub records with one address: the strongest fact wins
//     (Client over Past client over Never; Active over Nurturing).
//
// dryRun: reads only (Bee Hub and Mailchimp GETs) and reports what it WOULD
// change, per tag. Nothing here emails anyone from Bee Hub.
// ─────────────────────────────────────────────────────────────

import { supabaseService } from './supabase-service'
import { liveStatusTags } from './mailchimp-sync'
import { readFlows, type FlowsRead } from './mailchimp-flows'
import { mailchimpOpenFor } from './mailchimp-rollout'
import { apiBase } from './mailchimp'
import { emailKey } from './mailchimp-rules'
import { memberHash } from './mailchimp-member-archive'
import { locationReady } from './mailchimp-waiting'
import { BUYER_TAGS, STAGE_TAGS, STATUS_TAG_PREFIX } from './mailchimp-status-tags'
import { TAG_CATEGORY } from './tags'

export const REFRESH_BATCH = 200
export const STATUS_TAGS: readonly string[] = [...BUYER_TAGS, ...STAGE_TAGS]
const IS_STATUS = new Map(STATUS_TAGS.map((t) => [t.toLowerCase(), t]))
const BUYER_RANK: Record<string, number> = { 'Bee Hub: Client': 3, 'Bee Hub: Past client': 2, 'Bee Hub: Never': 1 }

type Deps = {
  db?: any
  fetchImpl?: (url: string, init: any) => Promise<any>
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  readFlowsImpl?: (args: any) => Promise<FlowsRead>
  wantImpl?: typeof liveStatusTags
  dryRun?: boolean
}

export type TagCount = { add: number; remove: number; heldBack: number }
export type RefreshReport =
  | { ok: true; dryRun: boolean; looked: number; addresses: number; subscribed: number; leftAlone: number; unreadable: number; changed: number; failed: number;
      perTag: Record<string, TagCount>; oldCleared: Record<string, TagCount>; oldKept: string[]; blockedBy: string[]; heldBackBy: Record<string, string[]>; oldStatusTagsSeen: Record<string, number> }
  | { ok: false; reason: 'not_open' | 'not_ready' | 'read_failed' | 'mailchimp_unreadable' }

/**
 * Pure: what to add and remove for one contact. A status tag is NEVER removed
 * when the same name is one of the person's own Bee Hub tags, project type or
 * source (want.own) — found 2026-11-28: 393 live records have the project
 * type "Client", which Bee Hub also sends as a tag, so "Client" on them may
 * mean their project, not a won card.
 */
export function tagPlan(have: readonly string[], want: { buyer: string; stage: string | null; own?: readonly string[] }) {
  const haveStatus = new Set(have.map((t) => IS_STATUS.get(String(t).trim().toLowerCase())).filter(Boolean) as string[])
  const wantSet = new Set([want.buyer, want.stage].filter(Boolean) as string[])
  const mine = new Set((want.own || []).map((t) => t.trim().toLowerCase()))
  return {
    add: Array.from(wantSet).filter((t) => !haveStatus.has(t)),
    remove: Array.from(haveStatus).filter((t) => !wantSet.has(t) && !mine.has(t.toLowerCase())),
  }
}

/** Pure: two records, one address — the strongest fact wins; their own tags are pooled. */
export function mergeWants(ws: Array<{ buyer: string; stage: string | null; own?: string[] }>) {
  let buyer = 'Bee Hub: Never', stage: string | null = null
  const own: string[] = []
  for (const w of ws) {
    own.push(...(w.own || []))
    if ((BUYER_RANK[w.buyer] || 0) > (BUYER_RANK[buyer] || 0)) buyer = w.buyer
    if (w.stage === 'Bee Hub: Active' || (w.stage === 'Bee Hub: Nurturing' && stage !== 'Bee Hub: Active')) stage = w.stage
  }
  return { buyer, stage, own }
}

/**
 * Every status tag Bee Hub ever sent WITHOUT the "Bee Hub: " prefix, exact
 * spelling: the old single tag's values (New, Attempting, Nurturing, Active,
 * Client, Past, no_contact) and the two-tag names sent plain before the
 * prefix (Client, Past client, Never, Nurturing, Active).
 */
export const OLD_STATUS_TAGS: readonly string[] = ['New', 'Attempting', 'Past', 'no_contact', 'Client', 'Past client', 'Never', 'Nurturing', 'Active']

/**
 * Pure: the plain-name status tags to clear from one contact — ONCE: only
 * while the contact carries no "Bee Hub: " tag yet. Once the refresh has
 * given them their prefixed tags, a plain "Active" or "Client" that appears
 * later was put there by someone else and is never touched.
 */
export function oldTagsToClear(have: readonly string[], own: readonly string[], ownerNames: ReadonlySet<string>): string[] {
  if (have.some((t) => t.startsWith(STATUS_TAG_PREFIX))) return []
  const mine = new Set(own.map((t) => t.trim().toLowerCase()))
  return OLD_STATUS_TAGS.filter((t) => have.includes(t) && !mine.has(t.toLowerCase()) && !ownerNames.has(t.toLowerCase()))
}

export async function refreshStatusTags(locationUuid: string, deps: Deps = {}): Promise<RefreshReport> {
  const db = deps.db || supabaseService
  const now = (deps.now || Date.now)()
  const doFetch = deps.fetchImpl || ((u: string, i: any) => fetch(u, i) as any)
  const sleep = deps.sleep || ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const flowsOf = deps.readFlowsImpl || readFlows
  const wantOf = deps.wantImpl || liveStatusTags
  const dryRun = deps.dryRun === true
  if (!mailchimpOpenFor(locationUuid)) return { ok: false, reason: 'not_open' }

  const { data: loc, error: locErr } = await db.from('locations')
    .select('mailchimp_connected, mailchimp_access_token, mailchimp_server_prefix, mailchimp_list_id, mailchimp_sync_live, mailchimp_first_sync_at')
    .eq('id', locationUuid).maybeSingle()
  if (locErr) return { ok: false, reason: 'read_failed' }
  if (!locationReady(loc)) return { ok: false, reason: 'not_ready' }

  const { data: people, error } = await db.from('leads')
    .select('id, email, mailchimp_synced_at')
    .eq('location_uuid', locationUuid)
    .is('archived_at', null).not('is_junk', 'is', true)
    .not('email', 'is', null)
    .or('mailchimp_choice.is.null,mailchimp_choice.neq.out')
    .in('mailchimp_status', ['subscribed', 'already_in_mailchimp'])
    .order('mailchimp_synced_at', { ascending: true, nullsFirst: true })
    .limit(REFRESH_BATCH)
  if (error) return { ok: false, reason: 'read_failed' }

  const perTag: Record<string, TagCount> = Object.fromEntries(STATUS_TAGS.map((t) => [t, { add: 0, remove: 0, heldBack: 0 }]))
  const oldCleared: Record<string, TagCount> = Object.fromEntries(OLD_STATUS_TAGS.map((t) => [t, { add: 0, remove: 0, heldBack: 0 }]))
  const report = { ok: true as const, dryRun, looked: (people || []).length, addresses: 0, subscribed: 0, leftAlone: 0, unreadable: 0, changed: 0, failed: 0, perTag, oldCleared, oldKept: [] as string[], blockedBy: [] as string[], heldBackBy: {} as Record<string, string[]>, oldStatusTagsSeen: {} as Record<string, number> }
  if (!people?.length) return report

  // THE LOCK, read live once for this location, this run.
  const flows = await flowsOf({ token: loc.mailchimp_access_token, serverPrefix: loc.mailchimp_server_prefix, listId: loc.mailchimp_list_id, fetchImpl: doFetch, sleep })
  if (!flows.ok) return { ok: false, reason: 'mailchimp_unreadable' }
  const startsOnTag = new Map<string, string[]>()
  for (const f of flows.tagFlows) if (f.tag) startsOnTag.set(f.tag.toLowerCase(), [...(startsOnTag.get(f.tag.toLowerCase()) || []), f.name])
  report.blockedBy = flows.flows.filter((f) => f.live && f.start === 'other').map((f) => f.name)
  const blocked = report.blockedBy.length > 0

  // Owner-made tag names in Bee Hub's own tag list: an old status name that is
  // also one of these is never cleared, anywhere.
  const { data: lk, error: lkErr } = await db.from('lookups').select('label, location_id, is_active').eq('category', TAG_CATEGORY)
  if (lkErr) return { ok: false, reason: 'read_failed' }
  const ownerNames = new Set<string>((lk || []).filter((t: any) => !t.location_id || t.location_id === locationUuid).map((t: any) => String(t.label || '').trim().toLowerCase()).filter((l: string) => OLD_STATUS_TAGS.some((o) => o.toLowerCase() === l)))
  report.oldKept = OLD_STATUS_TAGS.filter((t) => ownerNames.has(t.toLowerCase()))
  const want = await wantOf(db, people.map((p: any) => p.id), now)
  const byKey = new Map<string, { email: string; ids: string[] }>()
  for (const p of people) {
    const k = emailKey(p.email)
    if (!k || !want[p.id]) continue
    const g = byKey.get(k) || { email: String(p.email).trim(), ids: [] }
    g.ids.push(p.id); byKey.set(k, g)
  }
  report.addresses = byKey.size
  const base = apiBase(loc.mailchimp_server_prefix)
  const listPath = `${base}lists/${encodeURIComponent(loc.mailchimp_list_id)}/members/`
  const auth = { Authorization: `Bearer ${loc.mailchimp_access_token}` }
  const checked: string[] = []

  for (const [k, g] of Array.from(byKey.entries())) {
    let res: any
    try { res = await doFetch(`${listPath}${memberHash(k)}?fields=status,tags`, { method: 'GET', headers: auth, cache: 'no-store' }) } catch { report.unreadable++; continue }
    if (res.status === 404) { report.leftAlone++; checked.push(...g.ids); continue }
    if (res.status !== 200) { report.unreadable++; continue }
    let body: any = null
    try { body = JSON.parse(await res.text()) } catch { report.unreadable++; continue }
    checked.push(...g.ids)
    if (body?.status !== 'subscribed') { report.leftAlone++; continue }
    report.subscribed++
    const have: string[] = (Array.isArray(body?.tags) ? body.tags : []).map((t: any) => String(t?.name || ''))
    for (const t of have) if (OLD_STATUS_TAGS.some((o) => o.toLowerCase() === t.trim().toLowerCase())) report.oldStatusTagsSeen[t] = (report.oldStatusTagsSeen[t] || 0) + 1
    const merged = mergeWants(g.ids.map((id) => want[id]))
    const plan = tagPlan(have, merged)
    const old = oldTagsToClear(have, merged.own, ownerNames)
    if (!plan.add.length && !plan.remove.length && !old.length) continue
    const adds: string[] = [], removes: string[] = []
    for (const t of plan.add) {
      const starts = startsOnTag.get(t.toLowerCase())
      if (blocked || starts) { perTag[t].heldBack++; if (starts) report.heldBackBy[t] = starts; continue }
      adds.push(t)
    }
    for (const t of plan.remove) {
      if (blocked) { perTag[t].heldBack++; continue }
      removes.push(t)
    }
    const oldGone: string[] = []
    for (const t of old) {
      if (blocked) { oldCleared[t].heldBack++; continue }
      oldGone.push(t)
    }
    if (!adds.length && !removes.length && !oldGone.length) continue
    for (const t of adds) perTag[t].add++
    for (const t of removes) perTag[t].remove++
    for (const t of oldGone) oldCleared[t].remove++
    report.changed++
    if (dryRun) continue
    let w: any
    try {
      w = await doFetch(`${listPath}${memberHash(k)}/tags`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ tags: [...adds.map((name) => ({ name, status: 'active' })), ...[...removes, ...oldGone].map((name) => ({ name, status: 'inactive' }))] }) })
    } catch { w = { status: 0 } }
    if (!(w.status >= 200 && w.status < 300)) {
      report.failed++; report.changed--
      for (const t of adds) perTag[t].add--
      for (const t of removes) perTag[t].remove--
      for (const t of oldGone) oldCleared[t].remove--
      console.error('[mailchimp-tag-refresh] tag write failed', { status: w.status })
    }
  }

  // Walk on: the people looked at this run go to the back of the queue.
  if (!dryRun && checked.length) {
    for (let i = 0; i < checked.length; i += 200) {
      const { error: e } = await db.from('leads').update({ mailchimp_synced_at: new Date(now).toISOString() }).in('id', checked.slice(i, i + 200))
      if (e) console.error('[mailchimp-tag-refresh] checked stamp not saved', { error: e.message })
    }
  }
  return report
}

// lib/mailchimp-icon.ts
// ─────────────────────────────────────────────────────────────
// THE MAILCHIMP ICON ON A PERSON — the only Mailchimp control (Kevin,
// 2026-11-28 night). It touches MAILCHIMP ONLY: Nurturing is worked out on
// its own (lib/network/nurturing.ts) and never reads this.
//
//   GREY IT  → leads.mailchimp_choice 'out'. No automatic route ever adds
//              them again (the hourly adds and the single add both refuse a
//              greyed icon). If Mailchimp has them as subscribed or pending,
//              Bee Hub ARCHIVES them there (reversible) and remembers that it
//              did (mailchimp_status 'archived_by_bee_hub'). Unsubscribed or
//              cleaned people are never archived: their own "no" stays as it
//              is, for good.
//   LIGHT IT → the choice is cleared (lit is the default), and they are sent
//              straight away through addOneLeadToMailchimp, behind every
//              lock. Someone Bee Hub archived is restored; anyone else
//              already in Mailchimp is left exactly as they are. A refusal
//              comes back so the screen can show the centre dialog; one that
//              can clear up is tried again hourly (lib/mailchimp-waiting.ts).
//
// `how` says where the icon was pressed. The database only accepts the
// values its check lists (migrations/nurture_and_mailchimp_choices.sql):
// 'closed_lost' (the close screen) and 'nurturing_add' (the Add) are there;
// 'icon' (the person's own icon) needs migrations/mailchimp_choice_how_icon.sql,
// which Kevin runs. Until then a grey from the person's icon is refused by the
// database and the screen says it did not save.
// ─────────────────────────────────────────────────────────────

import { supabaseService } from './supabase-service'
import { mailchimpOpenFor } from './mailchimp-rollout'
import { apiBase } from './mailchimp'
import { addOneLeadToMailchimp, type AddOneResult } from './mailchimp-sync'
import { archiveMember, memberHash, ARCHIVABLE, BEE_HUB_ARCHIVED } from './mailchimp-member-archive'
import { recordTry } from './mailchimp-waiting'
import { emailKey } from './mailchimp-rules'

export const ICON_HOWS = ['icon', 'closed_lost', 'nurturing_add'] as const
export type IconHow = (typeof ICON_HOWS)[number]

export type GreyResult =
  | { ok: true; archived: boolean; mailchimp: 'archived' | 'not_there' | 'left_alone' | 'not_asked' | 'unreadable' | 'archive_failed' }
  | { ok: false; error: 'not_found' | 'not_saved' }

type Deps = { db?: any; fetchImpl?: (url: string, init: any) => Promise<any>; sleep?: (ms: number) => Promise<void>; now?: () => number; addOneImpl?: typeof addOneLeadToMailchimp }

export async function greyIcon(leadId: string, how: IconHow, by: string | null, deps: Deps = {}): Promise<GreyResult> {
  const db = deps.db || supabaseService
  const now = (deps.now || Date.now)()
  const iso = new Date(now).toISOString()
  const { data: lead, error } = await db.from('leads').select('id, email, location_uuid, mailchimp_status').eq('id', leadId).maybeSingle()
  if (error || !lead) return { ok: false, error: 'not_found' }
  // The choice first: whatever happens in Mailchimp, nothing adds them again.
  const saved = await db.from('leads').update({ mailchimp_choice: 'out', mailchimp_choice_at: iso, mailchimp_choice_how: how, mailchimp_choice_by: by, updated_at: iso }).eq('id', leadId)
  if (saved.error) return { ok: false, error: 'not_saved' }

  const k = emailKey(lead.email)
  if (!k || !mailchimpOpenFor(lead.location_uuid)) return { ok: true, archived: false, mailchimp: 'not_asked' }
  const { data: loc } = await db.from('locations').select('mailchimp_connected, mailchimp_access_token, mailchimp_server_prefix, mailchimp_list_id, mailchimp_sync_live').eq('id', lead.location_uuid).maybeSingle()
  // No connection: Bee Hub writes nothing to Mailchimp. (The roll-out list is
  // asked above; Kevin's switch no longer gates, 2026-12-14.)
  if (!loc || !loc.mailchimp_connected || !loc.mailchimp_access_token || !loc.mailchimp_server_prefix || !loc.mailchimp_list_id) return { ok: true, archived: false, mailchimp: 'not_asked' }
  const doFetch = deps.fetchImpl || ((u: string, i: any) => fetch(u, i) as any)
  const sleep = deps.sleep || ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const base = apiBase(loc.mailchimp_server_prefix)
  const hash = memberHash(k)
  let res: any
  try { res = await doFetch(`${base}lists/${encodeURIComponent(loc.mailchimp_list_id)}/members/${hash}?fields=status`, { method: 'GET', headers: { Authorization: `Bearer ${loc.mailchimp_access_token}` }, cache: 'no-store' }) }
  catch { return { ok: true, archived: false, mailchimp: 'unreadable' } }
  if (res.status === 404) return { ok: true, archived: false, mailchimp: 'not_there' }
  if (res.status !== 200) return { ok: true, archived: false, mailchimp: 'unreadable' }
  let status = ''
  try { status = String(JSON.parse(await res.text())?.status || '') } catch { status = '' }
  if (status === 'archived' && BEE_HUB_ARCHIVED.has(String(lead.mailchimp_status || ''))) {
    await db.from('leads').update({ mailchimp_status: 'archived_by_bee_hub', mailchimp_sync_error: null, updated_at: iso }).eq('id', leadId)
    return { ok: true, archived: true, mailchimp: 'archived' }
  }
  if (!ARCHIVABLE.has(status)) return { ok: true, archived: false, mailchimp: 'left_alone' }
  const a = await archiveMember({ doFetch, sleep, token: loc.mailchimp_access_token, base, listId: loc.mailchimp_list_id, hash })
  if (!a.ok) { console.error('[mailchimp-icon] archive failed', { status: a.status }); return { ok: true, archived: false, mailchimp: 'archive_failed' } }
  await db.from('leads').update({ mailchimp_status: 'archived_by_bee_hub', mailchimp_sync_error: null, updated_at: iso }).eq('id', leadId)
  return { ok: true, archived: true, mailchimp: 'archived' }
}

export type LightResult = { ok: true; mailchimp: AddOneResult | null } | { ok: false; error: 'not_found' | 'not_saved' }

export async function lightIcon(leadId: string, deps: Deps = {}): Promise<LightResult> {
  const db = deps.db || supabaseService
  const now = (deps.now || Date.now)()
  const iso = new Date(now).toISOString()
  const { data: lead, error } = await db.from('leads').select('id, location_uuid, mailchimp_status').eq('id', leadId).maybeSingle()
  if (error || !lead) return { ok: false, error: 'not_found' }
  // Lit is the default: the choice is cleared whole (the database's own rule).
  // A stop or give-up from before is cleared too, so they are tried afresh.
  const fresh: Record<string, unknown> = { mailchimp_choice: null, mailchimp_choice_at: null, mailchimp_choice_how: null, mailchimp_choice_by: null, updated_at: iso }
  if (/^(not_sent|gave_up)$/.test(String(lead.mailchimp_status || ''))) Object.assign(fresh, { mailchimp_status: null, mailchimp_sync_error: null })
  if (lead.mailchimp_status === 'gave_up_restore') Object.assign(fresh, { mailchimp_status: 'archived_by_bee_hub', mailchimp_sync_error: null })
  const saved = await db.from('leads').update(fresh).eq('id', leadId)
  if (saved.error) return { ok: false, error: 'not_saved' }
  if (!mailchimpOpenFor(lead.location_uuid)) return { ok: true, mailchimp: null }
  const addOne = deps.addOneImpl || addOneLeadToMailchimp
  const r = await addOne(leadId, { db, fetchImpl: deps.fetchImpl, sleep: deps.sleep, now: deps.now })
  await recordTry(leadId, r, { db, now: deps.now })
  return { ok: true, mailchimp: r }
}




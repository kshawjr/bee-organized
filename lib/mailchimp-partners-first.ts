// lib/mailchimp-partners-first.ts
// ─────────────────────────────────────────────────────────────
// THE PARTNER GAP (Kevin, 2026-12-11). A location's first sync (the Finish
// set-up press, the first-sync engine) sent leads only. Partners (the Network
// & Partners list) reach Mailchimp through the live sync (lib/mailchimp-live.ts),
// which only looks at records on its waiting list (mailchimp_changes). Its
// one-time seed covered the locations set up on 29 November; a partner at a
// location set up later went across only when their record changed.
//
// So: when a Finish set-up press runs to the end, every partner at that
// location who has an email and has never been sent is put on the live
// sync's waiting list. The live sync sends them within 15 minutes, under every
// rule it already applies to partners:
//   · partner_send_block_reason, checked right before the send (and here,
//     so the owner's number is honest) — never either unsubscribe store directly;
//   · the journey check, fresh, right before the location's writes and again
//     before its tags;
//   · 'Bee Hub: Network' + 'Bee Hub: Partner' / 'Bee Hub: Vendor', added and
//     removed one by one, never the whole set replaced;
//   · a partner and a lead on one address are ONE Mailchimp contact (mergeMember).
// Nothing is sent to Mailchimp from here. Nothing is queued until the full read
// of old unsubscribes (lib/mailchimp-said-no.ts) is done for this audience.
// ─────────────────────────────────────────────────────────────

import { emailKey } from './mailchimp-rules'

/** The one check every partner send makes (migrations/partner_emails.sql). */
export async function partnerBlock(db: any, partnerId: string): Promise<string | null> {
  try {
    const { data, error } = await db.rpc('partner_send_block_reason', { p_partner_id: partnerId })
    if (error) return 'check_failed'
    return data === null || data === undefined ? null : String(data)
  } catch { return 'check_failed' }
}

export type PartnerQueue = {
  /** Partners put on the waiting list now (they go within 15 minutes). */
  queued: number
  /** Not queued: they already went to Mailchimp once (the live sync keeps them current). */
  alreadySent: number
  /** Not queued: partner_send_block_reason says no (unsubscribed, no emails, …). */
  blocked: number
  /** Nothing queued, and why (the whole step was held). */
  held?: 'said_no_read_pending' | 'unreadable'
}

type Opts = {
  historyStateImpl: (db: any, locationUuid: string) => Promise<'done' | 'not_done' | 'unreadable'>
  partnerBlockImpl?: (db: any, partnerId: string) => Promise<string | null>
  /** Count only: nothing is written. */
  dryRun?: boolean
}

export async function queuePartnersForMailchimp(db: any, locationUuid: string, opts: Opts): Promise<PartnerQueue> {
  const out: PartnerQueue = { queued: 0, alreadySent: 0, blocked: 0 }
  // The old-unsubscribe read must be finished, the same hold as for leads.
  if ((await opts.historyStateImpl(db, locationUuid)) !== 'done') return { ...out, held: 'said_no_read_pending' }
  const blockOf = opts.partnerBlockImpl || partnerBlock

  const { data: partners, error } = await db.from('partners').select('id, email').eq('location_id', locationUuid).is('deleted_at', null)
  if (error) return { ...out, held: 'unreadable' }
  const withEmail = (partners || []).filter((p: any) => !!emailKey(p.email))
  if (!withEmail.length) return out

  // Never sent before = no mailchimp_sent row names them. Anyone already sent
  // is kept current by the live sync's own triggers.
  const keys = withEmail.map((p: any) => `partner:${p.id}`)
  const sent = new Set<string>()
  for (let i = 0; i < keys.length; i += 200) {
    const { data, error: e } = await db.from('mailchimp_sent').select('records').overlaps('records', keys.slice(i, i + 200))
    if (e) return { ...out, held: 'unreadable' }
    for (const s of data || []) for (const r of s.records || []) sent.add(r)
  }

  const toQueue: string[] = []
  for (const p of withEmail) {
    if (sent.has(`partner:${p.id}`)) { out.alreadySent++; continue }
    const block = await blockOf(db, p.id)
    // A check that fails is queued: the live sync checks again and holds them.
    if (block && block !== 'check_failed') { out.blocked++; continue }
    toQueue.push(p.id)
  }
  if (!toQueue.length || opts.dryRun) return { ...out, queued: toQueue.length }

  // On the waiting list. Someone already on it keeps their place (and any hold).
  const { error: qe } = await db.from('mailchimp_changes')
    .upsert(toQueue.map((id) => ({ kind: 'partner', record_id: id })), { onConflict: 'kind,record_id', ignoreDuplicates: true })
  if (qe) return { ...out, held: 'unreadable' }
  return { ...out, queued: toQueue.length }
}

/** The owner's line under the Finish set-up result, or null. */
export function partnerQueueWords(queued: unknown, list: string): string | null {
  const n = Number(queued || 0)
  if (!(n > 0)) return null
  return `${n.toLocaleString('en-US')} ${n === 1 ? 'contact' : 'contacts'} from your Network list reach${n === 1 ? 'es' : ''} ${list} within 15 minutes, tagged “Bee Hub: Network”. No email is sent from Bee Hub.`
}

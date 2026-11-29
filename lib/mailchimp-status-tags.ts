// lib/mailchimp-status-tags.ts
// ─────────────────────────────────────────────────────────────
// THE TWO STATUS TAGS a person carries into Mailchimp (Kevin, 2026-11-28
// night: "send both tags, not one … They are separate facts.")
//
//   1. WHAT THEY ARE TO US — from the Clients status's own tests:
//        'Client'       a Closed Won card, ever
//        'Past client'  no won card, but paid for work (paid_amount above 0)
//        'Never'        neither
//   2. WHERE THEY ARE NOW — from the Nurturing tab's rule (lib/network/nurturing.ts):
//        'Nurturing'    nothing in play
//        'Active'       something in play: an open card, a job under way,
//                       a quote out, an assessment booked
//      Nobody else gets this tag (the Inbox, junk and duplicates are never
//      sent to Mailchimp at all).
//
// They replace the single Clients-status tag ('New', 'Nurturing', 'Client'…)
// sent before.
//
// ALL FIVE CARRY THE PREFIX "Bee Hub: " (Kevin, 2026-11-28 night), so they can
// never clash with a project type, a source, or a tag an owner makes: 393 live
// records have the project type "Client", which Bee Hub also sends as a tag.
// Pure: no I/O.
// ─────────────────────────────────────────────────────────────

import type { NurtureVerdict } from './network/nurturing'

export const STATUS_TAG_PREFIX = 'Bee Hub: '
export const BUYER_TAGS = ['Bee Hub: Client', 'Bee Hub: Past client', 'Bee Hub: Never'] as const
export const STAGE_TAGS = ['Bee Hub: Nurturing', 'Bee Hub: Active'] as const

export function buyerTag(args: { won: boolean; paidAmount?: unknown }): (typeof BUYER_TAGS)[number] {
  if (args.won) return 'Bee Hub: Client'
  if ((Number(args.paidAmount) || 0) > 0) return 'Bee Hub: Past client'
  return 'Bee Hub: Never'
}

const IN_PLAY = new Set(['open_card', 'active_job', 'quote_out', 'assessment_booked'])
export function stageTag(v: Pick<NurtureVerdict, 'nurturing' | 'why'>): (typeof STAGE_TAGS)[number] | null {
  if (v.nurturing) return 'Bee Hub: Nurturing'
  return v.why && IN_PLAY.has(v.why) ? 'Bee Hub: Active' : null
}

// lib/nurture-mailchimp.ts
// ─────────────────────────────────────────────────────────────
// FL-137/135: after an owner's 'in' (or the auto-close's) is saved by
// lib/nurture-choice.ts, send that one person to Mailchimp. A thin door onto
// addOneLeadToMailchimp (lib/mailchimp-sync.ts), which holds every lock: it
// re-reads the saved choice itself, so nothing can reach Mailchimp without
// one. Kept apart from nurture-choice.ts so the silent paths never load a
// sender.
// ─────────────────────────────────────────────────────────────

import { addOneLeadToMailchimp, type AddOneResult } from './mailchimp-sync'
import { mailchimpOpenFor } from './mailchimp-rollout'
import { recordTry } from './mailchimp-waiting'

/** Send one person whose Mailchimp choice is 'in'. Null where Mailchimp is not open (nothing tried). */
export async function sendChosenToMailchimp(leadId: string, locationUuid: string | null, deps: Parameters<typeof addOneLeadToMailchimp>[1] = {}): Promise<AddOneResult | null> {
  if (!mailchimpOpenFor(locationUuid)) return null
  const r = await addOneLeadToMailchimp(leadId, deps)
  // Fix 1 (2026-11-28): a refusal is never silent — it is marked waiting
  // (tried again hourly for 30 days) or stopped, and shows on the Mailchimp
  // screen's waiting list straight away.
  await recordTry(leadId, r, { db: deps.db, now: deps.now })
  return r
}

// lib/mailchimp-wait-rules.ts
// ─────────────────────────────────────────────────────────────
// FL-137/135 fix 1 (Kevin, 2026-11-28): which refusals Bee Hub tries again.
// Plain lists with no imports, so the screen's "Not sent to Mailchimp"
// dialog and the server (lib/mailchimp-waiting.ts) read the very same rule.
//
//   STOPS AT ONCE — cannot clear up by itself: said no to marketing, the
//     Recycle Bin, no email, Mailchimp refused (or keeps refusing) the
//     address, nobody chose to send them (and: not found, Mailchimp not open).
//   KEEPS TRYING — can: a live journey, Mailchimp couldn't be checked,
//     sending switched off, set-up not finished. Not on Kevin's lists, put by
//     the same test: still a new enquiry, not connected, no audience, the
//     no-marketing list unreadable, "something went wrong".
//   Gives up 30 days after the owner's choice.
// ─────────────────────────────────────────────────────────────

export const WAIT_DAYS = 30

export const KEEPS_TRYING_OUTCOMES = [
  'signup_flows_live', 'mailchimp_unreadable', 'sync_not_enabled', 'setup_not_finished',
  'still_an_enquiry', 'not_connected', 'no_audience', 'no_list_unreadable', 'failed',
] as const

export const STOPS_AT_ONCE_OUTCOMES = [
  'said_no', 'recycle_bin', 'no_email', 'refused', 'held', 'not_chosen', 'not_found', 'not_open',
] as const

const KEEPS = new Set<string>(KEEPS_TRYING_OUTCOMES)
/** Will Bee Hub try this person again (hourly, up to 30 days)? */
export function willKeepTrying(outcome: unknown): boolean {
  return typeof outcome === 'string' && KEEPS.has(outcome)
}

// lib/mailchimp-wait-rules.ts
// ─────────────────────────────────────────────────────────────
// Which Mailchimp refusals Bee Hub tries again (Kevin's limit, 2026-11-28,
// carried into the no-tick-box design the same night). Plain lists with no
// imports, so the screen's "Not sent to Mailchimp" dialog and the server
// (lib/mailchimp-waiting.ts) read the very same rule.
//
//   STOPS AT ONCE — cannot clear up by itself: said no to marketing, the
//     Recycle Bin, no email, Mailchimp refused (or keeps refusing) the
//     address, the icon is greyed, a duplicate or junk lead (and: not found).
//   KEEPS TRYING — can: a live journey, Mailchimp couldn't be checked, the
//     no-marketing list couldn't be checked, "something went wrong". Every
//     hour, for 30 days from the first time they were held up; then given up,
//     with the reason kept.
//   NOT HELD AT ALL — the PERSON is fine, the location or their stage is not
//     ready: still in the Inbox, Mailchimp coming soon here, not connected,
//     no audience, sending switched off, set-up not finished. Nothing is
//     marked: the hourly adds pick them up on their own once it is ready
//     (only locations with the set-up finished are ever sent from), so no
//     30-day clock runs against them.
// ─────────────────────────────────────────────────────────────

export const WAIT_DAYS = 30

export const KEEPS_TRYING_OUTCOMES = [
  'signup_flows_live', 'mailchimp_unreadable', 'no_list_unreadable', 'failed',
] as const

export const STOPS_AT_ONCE_OUTCOMES = [
  'said_no', 'recycle_bin', 'no_email', 'refused', 'held', 'greyed_out', 'duplicate', 'not_found',
] as const

export const NOT_HELD_OUTCOMES = [
  'still_an_enquiry', 'not_open', 'not_connected', 'no_audience', 'sync_not_enabled', 'setup_not_finished',
] as const

const KEEPS = new Set<string>(KEEPS_TRYING_OUTCOMES)
/** Will Bee Hub try this person again (hourly, up to 30 days)? */
export function willKeepTrying(outcome: unknown): boolean {
  return typeof outcome === 'string' && KEEPS.has(outcome)
}
const LATER = new Set<string>(NOT_HELD_OUTCOMES)
/** Not held: they go on their own once the location (or their stage) is ready. */
export function goesOnItsOwnLater(outcome: unknown): boolean {
  return typeof outcome === 'string' && LATER.has(outcome)
}

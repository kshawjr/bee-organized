// components/hive/shared/mailchimpIconState.js
// ─────────────────────────────────────────────────────────────
// What a person's Mailchimp icon shows (Kevin, 2026-11-28 night). PURE, no
// imports, so every screen and the server read the same answer.
//
//   lit   — they are in Mailchimp, or on their way (past the Inbox, the
//           hourly adds), or waiting behind a live journey.
//   grey  — the owner greyed it: out of Mailchimp, and never added back by
//           any automatic route. Still in Nurturing: the icon is Mailchimp
//           only.
//   off   — cannot be pressed: no email, or they said no to marketing (a
//           person's own unsubscribe is permanent; Bee Hub never adds them
//           back, so there is nothing to put back).
// ─────────────────────────────────────────────────────────────

export function iconState(p) {
  const email = String(p?.email ?? '').trim()
  const choice = p?.mailchimpChoice ?? p?.mailchimp_choice ?? null
  const status = String(p?.mailchimpStatus ?? p?.mailchimp_status ?? '')
  const saidNo = !!(p?.saidNo ?? p?.noMarketing ?? (p?.marketing_opt_out === true || !!p?.marketing_unsubscribed_at))
  if (saidNo) return { state: 'said_no', lit: false, canToggle: false, label: 'Said no to marketing', hint: 'They said no to marketing emails. Bee Hub never adds them to Mailchimp.' }
  if (!email) return { state: 'no_email', lit: false, canToggle: false, label: 'No email', hint: 'No email address, so they can’t be in Mailchimp.' }
  if (choice === 'out') return { state: 'out', lit: false, canToggle: true, label: 'Out of Mailchimp', hint: 'Out of Mailchimp. Tap to put them back.' }
  if (status === 'subscribed' || status === 'already_in_mailchimp') return { state: 'in', lit: true, canToggle: true, label: 'In Mailchimp', hint: 'In Mailchimp. Tap to take them out.' }
  if (status.startsWith('waiting')) return { state: 'waiting', lit: true, canToggle: true, label: 'Waiting to go to Mailchimp', hint: 'Waiting to go to Mailchimp. Tap to keep them out.' }
  if (status === 'not_sent' || status.startsWith('gave_up')) return { state: 'not_sent', lit: true, canToggle: true, label: 'Not sent to Mailchimp', hint: 'Bee Hub couldn’t send them to Mailchimp. Tap to keep them out.' }
  return { state: 'going', lit: true, canToggle: true, label: 'Goes to Mailchimp', hint: 'Goes to Mailchimp once they are past the Inbox. Tap to keep them out.' }
}

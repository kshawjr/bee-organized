// lib/slack-bot.ts
// ─────────────────────────────────────────────────────────────
// Per-location Slack BOT-token transport: posts a new-lead notification into a
// location's Slack channel via chat.postMessage, using the bot token minted by
// the "Add to Slack" OAuth install (app/api/slack/callback).
//
// SEPARATE from lib/slack.ts. That module is the OLD twice-daily failure DIGEST,
// which posts to a single global SLACK_WEBHOOK_URL (incoming webhook). This is a
// DIFFERENT mechanism entirely: per-location OAuth bot token → chat.postMessage
// into that location's own workspace + channel. They share zero env vars, zero
// columns, zero call paths. Do NOT merge them.
//
// Mirrors lib/jobber.ts's per-location read + never-throw-on-failure contract,
// but SKIPS all of Jobber's rotation/refresh/throttle machinery — Slack bot
// tokens do NOT rotate (rotation left OFF), so there is nothing to refresh, no
// expiry to track, no throttle budget to manage.
//
// SLACK QUIRK: a 200 HTTP status can still be a LOGICAL failure — Slack Web API
// responses carry { ok: false, error: "…" } in the JSON body. We check that,
// not just res.ok, and surface channel_not_found / not_in_channel / invalid_auth
// explicitly. Never throws — returns { ok, skipped?, error? } so the caller
// (intake) can swallow it and keep the email + lead row untouched.
// ─────────────────────────────────────────────────────────────

import type { AutoRouteDecision } from '@/lib/zip-auto-route'
import { supabaseService } from './supabase-service'
import { resolveNotificationsLive } from './notifications-live'
import { disconnectSlackFromLocation } from './slack-disconnect'
import { formatLeadAddressLabeled } from './lead-address'
import { telHref, displayPhone } from '@/lib/phone'

const supabase = supabaseService

export const SLACK_POST_MESSAGE_URL = 'https://slack.com/api/chat.postMessage'

// Slack errors that mean the TOKEN IS DEAD — the app was uninstalled, the token
// revoked, or the workspace/bot deactivated. None of them can be fixed by
// retrying: the only cure is a fresh install.
//
// Deliberately NOT here: channel_not_found / not_in_channel / is_archived. Those
// mean the CHANNEL is wrong while the token is fine, and clearing a working
// connection over a channel problem would make the owner reinstall for nothing.
const DEAD_TOKEN_ERRORS = new Set(['invalid_auth', 'token_revoked', 'account_inactive'])

// The lead fields the notification renders — the same shape the email builder
// consumes (lib/lead-notification-email.ts NewLeadForNotification), so both
// channels carry identical information.
export type SlackLead = {
  id: string
  name: string
  email: string | null
  phone: string | null
  project_type: string | null
  request_details: string | null
  preferred_contact: string | null
  // Where the lead came from (leads.source). Human labels already ('Referral',
  // 'Instagram', …); the webform slug 'web_form' is humanized in the card.
  // Optional so the two callers that omit it typecheck + the line omits cleanly.
  source?: string | null
  // Captured address — rendered as a single adaptive full-width section (see
  // formatLeadAddressLabeled). Optional + omitted when nothing was collected; the
  // LABEL adapts (Zip / Location / Address) so a zip-only lead reads correctly.
  address?: string | null
  city?: string | null
  state?: string | null
  zip?: string | null
}

// Where a transferred lead came from and why — see buildLeadSlackMessage.
export type SlackTransfer = {
  from: string | null
  reason?: string | null
}

export type SlackPostResult = {
  ok: boolean
  // The posted message's id and channel, as Slack returned them — only on a
  // successful post, and only when Slack sent them. lib/other-card-sync.ts
  // keeps them for Other's cards so the card can be edited later.
  ts?: string
  channel?: string
  skipped?: string
  error?: string
  // Set only alongside skipped:'notifications_off' — why the gate said no
  // ('muted' | 'read_failed' | 'location_not_found'). Threaded so the
  // notification_log row can tell an expected mute from a missing column.
  // NOT `error`: nothing failed, and the routes warn on `error`.
  mutedReason?: string
}

// ── Location read (service-role) ──────────────────────────────
// Mirrors lib/jobber.ts getLocation: reads the location row so postToSlack can
// resolve the bot token + channel itself, keeping the token server-side and out
// of every caller's payload. Returns null (never throws) on a miss so callers
// degrade to a quiet no-op.
async function getSlackLocation(locationId: string): Promise<{
  slack_connected: boolean | null
  slack_bot_token: string | null
  slack_channel_id: string | null
} | null> {
  const { data, error } = await supabase
    .from('locations')
    .select('slack_connected, slack_bot_token, slack_channel_id')
    .eq('id', locationId)
    .maybeSingle()
  if (error || !data) return null
  return data as any
}

// ── Connection honesty ────────────────────────────────────────
// A revoked token or an uninstalled app used to leave slack_connected=true
// forever: the SlackCard kept showing a green "Connected · #leads" while every
// post failed, so the one person who could fix it had no signal that anything
// was wrong. When Slack tells us the token is dead, tear the connection down
// through the SAME helper the in-app Disconnect button uses, so the card falls
// back to "Add to Slack" and the owner can reconnect.
//
// FAIL-SOFT, like everything else on this rail: wrapped in its own try/catch and
// never surfaced to the caller. The post already failed; failing to record that
// must not change what postToSlack returns, and must never touch the email send
// or the API response.
async function clearDeadSlackConnection(locationId: string, slackError: string): Promise<void> {
  try {
    const { error } = await disconnectSlackFromLocation(locationId)
    if (error) {
      console.error('[slack-bot] could not clear dead connection for', locationId, '—', error)
      return
    }
    console.warn(
      `[slack-bot] Slack reported ${slackError} for location ${locationId} — ` +
        'connection cleared; the location must reinstall the app to resume posts',
    )
  } catch (err: any) {
    console.error('[slack-bot] clearing dead connection threw for', locationId, '—', err?.message || err)
  }
}

// ── mrkdwn escaping ───────────────────────────────────────────
// Slack mrkdwn only needs &, <, > escaped (link/entity delimiters). Applied to
// every interpolated field so a stray "<" in a lead name can't break a link.
function escapeMrkdwn(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// Captured field → value; blanks fall back to an em-dash, mirroring the email
// builder's dash() so a Slack post reads cleanly regardless of what the form
// collected.
const dash = (v: string | null | undefined): string =>
  v && v.trim() ? escapeMrkdwn(v.trim()) : '—'

// Phone → tappable tel: mrkdwn link `<tel:+1XXXXXXXXXX|(123) 456-7890>`.
// Target and label both come from lib/phone.ts — the one tel: shape and the
// one display shape. No dialable target → the label alone. Blank → em-dash,
// matching dash().
const telLink = (phone: string | null | undefined): string => {
  if (!phone || !phone.trim()) return '—'
  const href = telHref(phone)
  const label = escapeMrkdwn(displayPhone(phone))
  return href ? `<${href}|${label}>` : label
}

// Email → tappable mailto: mrkdwn link `<mailto:addr|addr>`. Blank → em-dash.
const mailtoLink = (email: string | null | undefined): string => {
  if (!email || !email.trim()) return '—'
  const e = escapeMrkdwn(email.trim())
  return `<mailto:${e}|${e}>`
}

// ── Card accents ──────────────────────────────────────────────
// The attachment `color` draws a left stripe on the whole card. Keyed by
// project type so a move visually reads different from an organizing job.
const TYPE_BLUE = '#2563eb' // moving / relocation
const TYPE_TEAL = '#0d9488' // organizing
const TYPE_GRAY = '#6b7280' // anything else / unknown / absent

// Distinct color by project type. Case-insensitive keyword match; organizing
// is checked BEFORE move so "Move-In/Out Organization" (organizing services)
// correctly read teal, while a pure "Moving" reads blue. Unmapped → gray.
export function projectTypeColor(type: string | null | undefined): string {
  const t = (type || '').toLowerCase()
  if (!t.trim()) return TYPE_GRAY
  if (t.includes('organiz')) return TYPE_TEAL
  if (t.includes('mov')) return TYPE_BLUE
  return TYPE_GRAY
}

// Source → human-friendly. leads.source is mostly already labels; the only
// slug in the wild is the webform's 'web_form'. null/blank → null (omit).
const humanizeSource = (s: string | null | undefined): string | null => {
  if (!s || !s.trim()) return null
  const v = s.trim()
  const low = v.toLowerCase()
  if (low === 'web_form' || low === 'webform' || low === 'website') return 'Website'
  // Slug (all-lower with separators) → Title Case; otherwise trust the label.
  if (v === low && /[_-]/.test(v)) {
    return v.split(/[_-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ')
  }
  return v
}

// ── Pure message builder ──────────────────────────────────────
// Formats the new-lead notification as a polished card: an `attachments`
// wrapper gives a color stripe (by project type) down the left edge, and the
// Block Kit body inside reads top-to-bottom — a headline section (bold name +
// "from <source>" on two lines), a divider, a 2-column field grid (Phone /
// Email / Project / Preferred contact), an optional (length-capped) request-
// details quote, action buttons, and a footer. Each VALUE appears exactly ONCE:
// source lives only in the headline, project only in the grid — no eyebrow
// badge, no Source grid cell (both were duplicates). Soft fields omit cleanly
// when absent, except Preferred contact which ALWAYS renders (— when empty): a
// name+phone-only lead still renders clean.
// Returns:
//   • text        — plain mrkdwn fallback (notification preview; UNCHANGED)
//   • attachments — [{ color, blocks }] — what Slack renders as the card
// Pure + testable (no Slack, no Supabase). postToSlack fills `channel`.
export function buildLeadSlackMessage(args: {
  lead: SlackLead
  locationName: string
  // Absolute Hub origin (no trailing slash) → `${baseUrl}/clients/${lead.id}`.
  // Null when no base URL is available — the Open button/link is omitted.
  leadUrl: string | null
  // #86 — returning client re-submitting the website form (intake SOLID-merge
  // path), not a genuinely new lead. Reframes the card: the notification-preview
  // summary, a "returning client" eyebrow, and the details label. Everything else
  // (field grid, Log call / Open buttons, colour stripe) is identical. Bee Hub
  // references stay — Slack only posts where the office INSTALLED the Bee Hub app,
  // so the #91 non-hub concern is email-only. Defaults false.
  resubmission?: boolean
  // Corporate moved this lead here (POST /api/leads/:id/transfer). Adds ONE
  // line above the headline saying where it came from and why, and reframes
  // the preview summary; the rest of the card is the new-lead card unchanged.
  // `from` is the old location's name ("Other" for the unrouted queue);
  // `reason` is what corporate typed, absent for an unrouted lead.
  transfer?: SlackTransfer | null
}): { text: string; attachments: any[] } {
  const { lead, locationName, leadUrl } = args
  const resubmission = args.resubmission === true
  const transfer = args.transfer ?? null
  const name = dash(lead.name)

  // ── Top-level text = single-line summary (NOT the full detail) ─────────
  // The card lives in `attachments` (for the color stripe), and Slack renders a
  // non-empty top-level `text` as a VISIBLE body ABOVE the attachment. A rich
  // multi-line `text` therefore double-posted every field as a plain block over
  // the card. Keep the top-level `text` to a one-line summary so ONLY the card
  // renders; the card blocks below carry every detail. The same string is set as
  // the attachment `fallback` for non-block clients / notification previews.
  // The lead NAME is intentionally NOT in the summary/notification line — it is
  // the card's headline. Graceful: a missing location omits its parens cleanly.
  const locPart = locationName?.trim() ? ` (${escapeMrkdwn(locationName.trim())})` : ''
  // #86 — the notification-preview line leads with the framing so a returning
  // client reads as one in the push/preview, not "New lead".
  const summary = transfer
    ? `🔀 Lead moved to you${locPart}`
    : resubmission ? `🔁 Returning client${locPart}` : `🐝 New lead${locPart}`
  const text = summary

  // ── Resolved, display-ready soft fields (null = omit) ──────
  const projectLabel = lead.project_type?.trim() ? escapeMrkdwn(lead.project_type.trim()) : null
  const sourceRaw = humanizeSource(lead.source)
  const sourceLabel = sourceRaw ? escapeMrkdwn(sourceRaw) : null
  // Preferred contact ALWAYS renders in the grid — dash() gives the em-dash
  // fallback when empty (never omitted, unlike the other soft fields).
  const prefValue = dash(lead.preferred_contact)
  const hasPhone = !!lead.phone?.trim()
  const hasEmail = !!lead.email?.trim()

  const blocks: any[] = []

  // 0. Transfer line — the one thing a moved lead's card adds. Origin and
  //    reason are escaped like every other field; the reason is capped so a
  //    long one can't push the card past Slack's "Show more" fold (the full
  //    reason is on the lead's Timeline).
  if (transfer) {
    const from = transfer.from?.trim() ? escapeMrkdwn(transfer.from.trim()) : 'another location'
    const reasonRaw = transfer.reason?.trim() || ''
    const reasonShown = reasonRaw.length > 140 ? `${reasonRaw.slice(0, 140)}…` : reasonRaw
    const line = reasonShown
      ? `🔀 *Moved here* from ${from} — ${escapeMrkdwn(reasonShown)}`
      : `🔀 *Moved here* from ${from}`
    blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: line }] })
  }

  // 1. Returning-client eyebrow (#86) — a small context line ABOVE the headline
  //    on the resubmission card only, so someone reading the card body (not just
  //    the preview) sees this person is already in their list. A new lead omits
  //    it entirely, keeping that card byte-identical.
  if (resubmission) {
    blocks.push({
      type: 'context',
      elements: [{ type: 'mrkdwn', text: '🔁 *Returning client* — submitted the website form again' }],
    })
  }

  // 2. Headline — the bold name and the "from <source>" meta on TWO LINES of a
  //    SINGLE section block, so Slack renders them tight together (not spaced as
  //    two blocks). Source lives ONLY here; its line drops when source is absent.
  const headline = sourceLabel ? `*${name}*\nfrom ${sourceLabel}` : `*${name}*`
  blocks.push({ type: 'section', text: { type: 'mrkdwn', text: headline } })

  // 3. Divider between the headline and the field grid.
  blocks.push({ type: 'divider' })

  // 4. Fields — 2-column grid: Phone / Email / Project / Preferred contact.
  //    Phone/Email/Project omit when absent; Preferred contact ALWAYS shows
  //    (— when empty). Source is NOT here — it lives only in the meta line above.
  const fields: any[] = []
  if (hasPhone) fields.push({ type: 'mrkdwn', text: `*Phone:*\n${telLink(lead.phone)}` })
  if (hasEmail) fields.push({ type: 'mrkdwn', text: `*Email:*\n${mailtoLink(lead.email)}` })
  if (projectLabel) fields.push({ type: 'mrkdwn', text: `*Project:*\n${projectLabel}` })
  fields.push({ type: 'mrkdwn', text: `*Preferred contact:*\n${prefValue}` })
  blocks.push({ type: 'section', fields })

  // 4b. Address — a FULL-WIDTH section (not a 2-col grid cell): the value can be
  //    a whole street line and would wrap awkwardly in a column. Adaptive label
  //    (Zip / Location / Address) via the same helper the email uses, and omitted
  //    entirely when nothing was collected. escapeMrkdwn the value like every
  //    other interpolated field.
  const addr = formatLeadAddressLabeled(lead)
  if (addr) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: `*${addr.label}:*\n${escapeMrkdwn(addr.value)}` },
    })
  }

  // 5. What they told us — labeled quote, only when present. This is the card's
  //    tallest variable-height element, so the shown text is capped at 140 chars
  //    (+ "…") to keep the whole card under Slack's "Show more" fold — the full
  //    details always live in Bee Hub via the Open button. Card-display only:
  //    the stored lead + the email carry the untruncated text.
  if (lead.request_details?.trim()) {
    const details = lead.request_details.trim()
    const shown = details.length > 140 ? `${details.slice(0, 140)}…` : details
    const detailsLabel = resubmission ? 'What they told us this time' : 'What they told us'
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: `*${detailsLabel}:*\n>${escapeMrkdwn(shown)}` },
    })
  }

  // 6. Actions — Log call (primary/green) + optional Open in Bee Hub. The
  //    log_call action_id + value (lead id) are the interactivity contract —
  //    DO NOT change them.
  const elements: any[] = [
    {
      type: 'button',
      text: { type: 'plain_text', text: '📞 Log call', emoji: true },
      style: 'primary',
      action_id: 'log_call',
      value: lead.id,
    },
  ]
  if (leadUrl) {
    elements.push({
      type: 'button',
      text: { type: 'plain_text', text: 'Open in Bee Hub', emoji: true },
      url: leadUrl,
    })
  }
  blocks.push({ type: 'actions', elements })

  // 7. Footer — location provenance (time omitted; the builder is pure).
  blocks.push({
    type: 'context',
    elements: [{ type: 'mrkdwn', text: `${escapeMrkdwn(locationName)} · via Bee Hub` }],
  })

  // 8. Trailing divider so consecutive lead cards visually separate.
  blocks.push({ type: 'divider' })

  return { text, attachments: [{ color: projectTypeColor(lead.project_type), fallback: summary, blocks }] }
}

// ── Transport: chat.postMessage ───────────────────────────────
// Reads the location's bot token + channel, posts the message, and returns a
// non-throwing result. Quiet no-op (skipped) when Slack isn't connected /
// configured — a location without Slack is a normal state, exactly like an
// email location with zero recipients.
export async function postToSlack(
  locationId: string,
  message: { text: string; blocks?: any[]; attachments?: any[] },
): Promise<SlackPostResult> {
  const loc = await getSlackLocation(locationId)
  if (!loc) {
    return { ok: false, skipped: 'location_not_found' }
  }
  if (!loc.slack_connected || !loc.slack_bot_token || !loc.slack_channel_id) {
    return { ok: false, skipped: 'not_connected' }
  }

  try {
    const res = await fetch(SLACK_POST_MESSAGE_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${loc.slack_bot_token}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      // unfurl_links/unfurl_media:false suppress Slack's auto-preview of the
      // "Open in Bee Hub" deep-link (the beehive.beeorganized.com site-preview
      // block that pushed the card past "Show more"). The button stays intact —
      // only the auto-generated preview is suppressed.
      body: JSON.stringify({
        channel: loc.slack_channel_id,
        unfurl_links: false,
        unfurl_media: false,
        ...message,
      }),
      cache: 'no-store',
    })

    // A non-2xx HTTP status is a transport failure (rate-limit 429, 5xx, …).
    if (!res.ok) {
      console.error('[slack-bot] chat.postMessage HTTP', res.status, 'for', locationId)
      return { ok: false, error: `slack_http_${res.status}` }
    }

    // CRITICAL: HTTP 200 can still be a logical failure. Slack Web API puts the
    // real outcome in the JSON body's { ok, error }.
    const json = await res.json().catch(() => null as any)
    if (!json || json.ok !== true) {
      const err = json?.error || 'unknown_error'
      // channel_not_found / not_in_channel / invalid_auth are the actionable
      // ones (bad channel, bot not invited, uninstalled) — logged distinctly.
      console.error('[slack-bot] chat.postMessage not ok for', locationId, '—', err)
      // A dead token additionally clears the connection so the UI stops lying
      // about being connected. Awaited (not fire-and-forget) so the write can't
      // be cut short by the serverless instance freezing after the response.
      if (DEAD_TOKEN_ERRORS.has(err)) {
        await clearDeadSlackConnection(locationId, err)
      }
      return { ok: false, error: err }
    }

    return typeof json.ts === 'string' && json.ts
      ? { ok: true, ts: json.ts, channel: typeof json.channel === 'string' ? json.channel : undefined }
      : { ok: true }
  } catch (err: any) {
    console.error('[slack-bot] chat.postMessage threw for', locationId, '—', err?.message || err)
    return { ok: false, error: String(err?.message || err) }
  }
}

// ── Convenience: build + post in one call ─────────────────────
// What the intake route calls. Non-throwing end to end. baseUrl builds the
// /clients/<id> deep-link (same source the email uses); null just omits it.
//
// GATED on notifications_live, mirroring the email rail. The gate lives here
// rather than at the two call sites so both are covered by construction — and
// here rather than in postToSlack because postToSlack is the generic transport
// (interactivity replies go through it too); this flag gates NEW-LEAD
// notifications, not every message Bee Hub ever posts to a channel.
export async function notifyNewLeadSlack(args: {
  locationId: string
  locationName: string | null
  lead: SlackLead
  baseUrl?: string | null
  // #86 — returning client re-submitting (intake SOLID-merge path). Forwarded to
  // the card builder for the reframed copy; the gate/transport are unchanged.
  resubmission?: boolean
  // A corporate transfer (the transfer route). Forwarded to the card builder.
  transfer?: SlackTransfer | null
  // FL-368: intake's auto-route held this lead in Other. The Other card says
  // why (near-tie, no map point…). Ignored on a franchise card.
  autoRouteHold?: AutoRouteDecision | null
}): Promise<SlackPostResult> {
  const { locationId, lead, baseUrl } = args

  // Before building the message or touching the location's Slack columns: a
  // muted location must not post, even if it has the app installed.
  const gate = await resolveNotificationsLive(locationId)
  if (!gate.live) {
    console.log(
      `[slack-bot] location ${locationId} is not notifications_live (${gate.reason}) — ` +
        `no Slack post for lead ${lead.id}`,
    )
    // A skip, but the ONE skip that gets logged — see logSlackNotification.
    return {
      ok: false,
      skipped: 'notifications_off',
      mutedReason: gate.error ? `${gate.reason}: ${gate.error}` : gate.reason,
    }
  }

  const locationName = args.locationName?.trim() || 'your location'
  const leadUrl = baseUrl ? `${baseUrl.replace(/\/$/, '')}/clients/${lead.id}` : null

  // OTHER gets the route-suggestion card (20 Oct 2026): the same lead details
  // with the three closest hives as buttons, Leave in Other, and — only past
  // 75 measured miles — Not in our service area. The suggestion reads the
  // lead and the zip map; if that fails the card still posts, saying so, so a
  // lead in Other is never left without a card. Imported lazily: the
  // suggestion pulls in the zip map, which no franchise card needs.
  if (gate.unroutedQueue) {
    const { suggestRouteForLead } = await import('@/lib/route-suggestion')
    const { buildRouteSuggestionSlackMessage } = await import('@/lib/route-suggestion-slack')
    let suggestion = null
    try {
      suggestion = await suggestRouteForLead(lead.id)
    } catch (err: any) {
      console.error('[slack-bot] route suggestion failed for lead', lead.id, '—', err?.message || err)
    }
    const posted = await postToSlack(locationId, buildRouteSuggestionSlackMessage({ lead, suggestion, leadUrl, autoRouteHold: args.autoRouteHold ?? null }))
    // Remember which message is this lead's card, so it can be edited when
    // the lead leaves Other by any route (lib/other-card-sync.ts). Fail-soft.
    if (posted.ok && posted.ts && posted.channel) {
      const { recordOtherCard } = await import('@/lib/other-card-sync')
      await recordOtherCard({ leadId: lead.id, locationUuid: locationId, channelId: posted.channel, messageTs: posted.ts })
    }
    return posted
  }

  const message = buildLeadSlackMessage({
    lead,
    locationName,
    leadUrl,
    resubmission: args.resubmission === true,
    transfer: args.transfer ?? null,
  })
  return postToSlack(locationId, message)
}

// ── FL-368: an auto-routed lead, told to Other's channel ──────
// Intake landed the lead at its nearest hive; that hive's own card is the
// ordinary one (notifyNewLeadSlack). This is the line for Leslie's channel,
// where the lead's card would otherwise have been: where it went, how far,
// that it was the nearest. Same gate as every new-lead post — Other's
// notifications_live. Not recorded as an Other card: the lead isn't in Other,
// so nothing should ever edit it as one. Non-throwing.
export async function notifyAutoRoutedSlack(args: {
  otherLocationId: string
  lead: SlackLead
  decision: Extract<AutoRouteDecision, { routed: true }>
  baseUrl?: string | null
}): Promise<SlackPostResult> {
  const { otherLocationId, lead, decision, baseUrl } = args
  const gate = await resolveNotificationsLive(otherLocationId)
  if (!gate.live) {
    return {
      ok: false,
      skipped: 'notifications_off',
      mutedReason: gate.error ? `${gate.reason}: ${gate.error}` : gate.reason,
    }
  }
  const leadUrl = baseUrl ? `${baseUrl.replace(/\/$/, '')}/clients/${lead.id}` : null
  const { buildAutoRoutedSlackMessage } = await import('@/lib/route-suggestion-slack')
  return postToSlack(otherLocationId, buildAutoRoutedSlackMessage({ lead, decision, leadUrl }))
}

// ── users.info: Slack user id → email ─────────────────────────
// Resolves a clicking Slack user to their email so the interactivity handler
// can match a hub_user (we store no slack_user_id). Uses the location's bot
// token; needs the app's `users:read.email` scope. Never throws — returns null
// on any miss (no scope, no email set, API error) so the caller degrades to an
// unattributed touchpoint rather than failing the click.
export async function getSlackUserEmail(
  botToken: string,
  slackUserId: string,
): Promise<string | null> {
  try {
    const res = await fetch(
      `https://slack.com/api/users.info?user=${encodeURIComponent(slackUserId)}`,
      { headers: { Authorization: `Bearer ${botToken}` }, cache: 'no-store' },
    )
    const json = await res.json().catch(() => null as any)
    if (!json || json.ok !== true) {
      console.error('[slack-bot] users.info not ok for', slackUserId, '—', json?.error || 'unknown')
      return null
    }
    const email = json.user?.profile?.email
    return typeof email === 'string' && email.trim() ? email.trim() : null
  } catch (err: any) {
    console.error('[slack-bot] users.info threw for', slackUserId, '—', err?.message || err)
    return null
  }
}

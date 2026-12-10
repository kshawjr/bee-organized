// lib/close-handover-email.ts
// ─────────────────────────────────────────────────────────────
// ONE email per review batch to the location that just picked people up from
// a closing location (FL-282). Lists every person in the batch: name, what
// card they had, how to reach them, and a link to each in Bee Hub.
//
// It travels the same road as the new-lead email (lib/lead-notification-email):
//   · the receiving location's notifications_live gate first (muted → logged,
//     not sent)
//   · the same recipients (resolveLeadRecipients) plus the global CC
//   · the same sender (notifications@beeorganized.com), as "Bee Hub" — this
//     email goes to owners, never to clients
// One message per batch, never one per person. email_kind 'close_handover'.
// ─────────────────────────────────────────────────────────────

import { sendEmailDirect } from './resend'
import { resolveLeadRecipients, resolveGlobalCcRecipients, type EffectiveRecipient } from './notification-recipients'
import { logNotification } from './notification-log'
import { resolveNotificationsLive } from './notifications-live'
import { displayPhone } from './phone'
import { buildBrandedShellHtml, EMAIL_TEXT, NO_FOOTER } from './drip-email-layout'

export const HANDOVER_KIND = 'close_handover'
const FROM_EMAIL = process.env.LEAD_NOTIFY_FROM_EMAIL || 'notifications@beeorganized.com'
const FROM_NAME = process.env.LEAD_NOTIFY_FROM_NAME || 'Bee Hub'
const REPLY_TO = process.env.LEAD_NOTIFY_REPLY_TO_EMAIL || 'admin@beeorganized.com'

export type HandoverPerson = {
  id: string
  name: string | null
  email: string | null
  phone: string | null
  city: string | null
  state: string | null
  zip: string | null
  stages: string[]
}

export type HandoverResult = { sent: boolean; recipientCount: number; muted?: boolean; error?: string }

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

const place = (p: HandoverPerson): string => [[p.city, p.state].filter(Boolean).join(', '), p.zip].filter(Boolean).join(' ')

export function handoverSubject(count: number, fromName: string): string {
  return count === 1
    ? `1 lead from ${fromName} is now yours`
    : `${count} leads from ${fromName} are now yours`
}

export function buildHandoverEmail(args: { destName: string; fromName: string; people: HandoverPerson[]; baseUrl: string | null }) {
  const { destName, fromName, people } = args
  const base = args.baseUrl ? args.baseUrl.replace(/\/$/, '') : null
  const subject = handoverSubject(people.length, fromName)
  const intro = `${fromName} has closed. ${people.length === 1 ? 'This person' : `These ${people.length} people`} had an open request or estimate there and ${people.length === 1 ? 'is' : 'are'} now with ${destName}.`
  const jobber = `They are not in your Jobber yet. When you're ready, open each one in Bee Hub and use Send to Jobber.`

  const rows = people.map((p) => {
    const name = esc(p.name?.trim() || 'No name')
    const link = base ? `<a href="${esc(`${base}/clients/${p.id}`)}" style="color:#054E4A;font-weight:600;text-decoration:none;">${name}</a>` : `<b>${name}</b>`
    const bits = [p.stages.join(' + '), p.phone ? displayPhone(p.phone) : '', p.email || '', place(p)].filter(Boolean).map((x) => esc(String(x)))
    return `<tr><td style="padding:10px 0;border-top:1px solid #EEEEEE;font-size:14px;line-height:20px;color:${EMAIL_TEXT};">${link}<div style="font-size:13px;color:#5A5C59;">${bits.join(' · ')}</div></td></tr>`
  }).join('')

  const card = `
    <div style="font-size:15px;line-height:22px;color:${EMAIL_TEXT};">
      <p style="margin:0 0 12px 0;">${esc(intro)}</p>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">${rows}</table>
      <p style="margin:14px 0 0 0;">${esc(jobber)}</p>
    </div>`
  const footer = `<div style="margin:0;font-size:12px;line-height:1.6;color:${EMAIL_TEXT};">Sent by Bee Hub · You're receiving this because you get new-lead notifications for ${esc(destName)}.</div>`
  const html = buildBrandedShellHtml(card, footer, NO_FOOTER('an internal hand-over notice'))

  const text = [
    'BEE ORGANIZED — Simplify Your Hive',
    '',
    intro,
    '',
    ...people.map((p) => {
      const bits = [p.stages.join(' + '), p.phone ? displayPhone(p.phone) : '', p.email || '', place(p)].filter(Boolean)
      return `• ${p.name?.trim() || 'No name'} — ${bits.join(' · ')}${base ? `\n  ${base}/clients/${p.id}` : ''}`
    }),
    '',
    jobber,
    '',
    `Sent by Bee Hub · You're receiving this because you get new-lead notifications for ${destName}.`,
  ].join('\n')

  return { subject, html, text }
}

export async function sendHandoverEmail(args: {
  dest: { id: string; name: string; location_id: string }
  from: { id: string; name: string }
  people: HandoverPerson[]
  baseUrl: string | null
}): Promise<HandoverResult> {
  const { dest, from, people } = args
  const logContext = {
    lead_id: null as any,
    lead_name: `${people.length} from ${from.name}`,
    location_id: dest.id,
    location_slug: dest.location_id,
    email_kind: HANDOVER_KIND,
  }
  const gate = await resolveNotificationsLive(dest.id)
  if (!gate.live) {
    await logNotification({ ...logContext, channel: 'email', send_status: 'muted', error: gate.error ? `${gate.reason}: ${gate.error}` : gate.reason })
    return { sent: false, recipientCount: 0, muted: true }
  }
  let recipients: EffectiveRecipient[]
  try {
    recipients = await resolveLeadRecipients(dest.id, null)
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    await logNotification({ ...logContext, channel: 'email', send_status: 'failed', error })
    return { sent: false, recipientCount: 0, error }
  }
  let globalCc: EffectiveRecipient[] = []
  try { globalCc = await resolveGlobalCcRecipients() } catch { /* corporate visibility only */ }

  // One address, one place: a location recipient wins over the global CC.
  const seen = new Set<string>()
  const to: string[] = []
  const cc: string[] = []
  for (const r of recipients) {
    const e = r.email?.trim(); if (!e || seen.has(e.toLowerCase())) continue
    seen.add(e.toLowerCase()); to.push(e)
  }
  for (const r of globalCc) {
    const e = r.email?.trim(); if (!e || seen.has(e.toLowerCase())) continue
    seen.add(e.toLowerCase()); cc.push(e)
  }
  if (to.length + cc.length === 0) {
    await logNotification({ ...logContext, channel: 'email', send_status: 'zero_recipients' })
    return { sent: false, recipientCount: 0 }
  }
  const { subject, html, text } = buildHandoverEmail({ destName: dest.name, fromName: from.name, people, baseUrl: args.baseUrl })
  const result = await sendEmailDirect({
    from: FROM_EMAIL,
    fromName: FROM_NAME,
    replyTo: REPLY_TO,
    to: to.length ? to : cc,
    ...(to.length && cc.length ? { cc } : {}),
    subject,
    html,
    text,
    ...logContext,
  })
  const count = to.length + cc.length
  if (!result.success) return { sent: false, recipientCount: count, error: result.error }
  return { sent: true, recipientCount: count }
}

// @vitest-environment node
// FL-282: the ONE email a receiving location gets per review batch.
//   · from Bee Hub (notifications@), never from a person; never names Claude
//   · lists every person, links each to their record
//   · the receiving location's notifications switch is obeyed (muted → logged, not sent)
//   · one address is never both To and CC
import { describe, it, expect, vi, beforeEach } from 'vitest'

const m = vi.hoisted(() => ({
  live: { live: true } as any,
  recipients: [{ email: 'owner@den.example' }, { email: 'Admin@beeorganized.com' }] as any[],
  cc: [{ email: 'admin@beeorganized.com' }, { email: 'kevin@corp.example' }] as any[],
  send: vi.fn(async (_a: any) => ({ success: true, id: 're-1' })),
  log: vi.fn(async (_a: any) => {}),
}))
vi.mock('@/lib/resend', () => ({ sendEmailDirect: m.send }))
vi.mock('./resend', () => ({ sendEmailDirect: m.send }))
vi.mock('./notifications-live', () => ({ resolveNotificationsLive: async () => m.live }))
vi.mock('./notification-recipients', () => ({ resolveLeadRecipients: async () => m.recipients, resolveGlobalCcRecipients: async () => m.cc }))
vi.mock('./notification-log', () => ({ logNotification: m.log }))

import { buildHandoverEmail, sendHandoverEmail, handoverSubject, HANDOVER_KIND } from '@/lib/close-handover-email'

const people = [
  { id: 'l1', name: 'Pat <Client>', email: 'pat@example.com', phone: '8165550100', city: 'Kansas City', state: 'MO', zip: '64101', stages: ['Request'] },
  { id: 'l2', name: null, email: null, phone: null, city: null, state: null, zip: null, stages: ['Request', 'Estimate'] },
]
const args = { dest: { id: 'den', name: 'Denver', location_id: 'loc_denver' }, from: { id: 'kc', name: 'Kansas City' }, people, baseUrl: 'https://hub.example/' }

beforeEach(() => { m.send.mockClear(); m.log.mockClear(); m.live = { live: true } })

describe('the hand-over email', () => {
  it('says who closed, who moved, and what to do about Jobber; links each person; escapes names', () => {
    const { subject, html, text } = buildHandoverEmail({ destName: 'Denver', fromName: 'Kansas City', people, baseUrl: 'https://hub.example/' })
    expect(subject).toBe('2 leads from Kansas City are now yours')
    expect(handoverSubject(1, 'Reno')).toBe('1 lead from Reno is now yours')
    expect(text).toContain('Kansas City has closed. These 2 people had an open request or estimate there and are now with Denver.')
    expect(text).toContain("They are not in your Jobber yet. When you're ready, open each one in Bee Hub and use Send to Jobber.")
    expect(html).toContain('href="https://hub.example/clients/l1"')
    expect(html).toContain('href="https://hub.example/clients/l2"')
    expect(html).toContain('Pat &lt;Client&gt;')
    expect(html).not.toContain('<Client>')
    expect(text).toContain('• No name — Request + Estimate')
    expect(text).toContain('(816) 555-0100')
    for (const s of [subject, html, text]) expect(s.toLowerCase()).not.toContain('claude')
  })

  it('sends once, from Bee Hub, To the location and CC corporate, never the same address twice', async () => {
    const out = await sendHandoverEmail(args)
    expect(m.send).toHaveBeenCalledTimes(1)
    const a = m.send.mock.calls[0][0]
    expect(a).toMatchObject({ from: 'notifications@beeorganized.com', fromName: 'Bee Hub', replyTo: 'admin@beeorganized.com', email_kind: HANDOVER_KIND, location_id: 'den', lead_id: null })
    expect(a.to).toEqual(['owner@den.example', 'Admin@beeorganized.com'])
    expect(a.cc).toEqual(['kevin@corp.example'])
    expect(out).toEqual({ sent: true, recipientCount: 3 })
  })

  it('a muted location gets nothing; the mute is logged', async () => {
    m.live = { live: false, reason: 'notifications_off' }
    const out = await sendHandoverEmail(args)
    expect(m.send).not.toHaveBeenCalled()
    expect(out).toEqual({ sent: false, recipientCount: 0, muted: true })
    expect(m.log).toHaveBeenCalledWith(expect.objectContaining({ send_status: 'muted', email_kind: HANDOVER_KIND }))
  })
})

// @vitest-environment node
// FL-282: which location signs a scheduled stage email after a person moves?
//
// Proven here through the REAL send path (sendStageEmail): it reads the
// lead's location AT SEND TIME, not when the email was scheduled. So:
//   · a person moved out of a closing location would be emailed as the
//     RECEIVING location — which is why the review's move cancels their
//     pending stage emails (a Closed Won follow-up for the departing owner's
//     job, signed by someone else);
//   · nobody's email is ever signed by the closed location after Finish
//     closing, because Finish cancels every pending one for everyone still
//     there (beta-location-close.test.ts pins both cancels).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { sharedFake as h } from './fake-close-db.test-helper'

vi.mock('@/lib/supabase-service', async () => {
  const { sharedFake } = await import('./fake-close-db.test-helper')
  return { supabaseService: { ...sharedFake.db, from: sharedFake.db.from, rpc: async () => ({ data: false, error: null }) } }
})
const sendEmailMock = vi.hoisted(() => vi.fn(async (_a: any) => ({ success: true, id: 're-1' })))
vi.mock('@/lib/resend', async (orig) => ({ ...(await orig<typeof import('@/lib/resend')>()), sendEmail: sendEmailMock }))
vi.mock('@/lib/owner-resolution', () => ({ getPrimaryOwnerForLocation: vi.fn(async () => null) }))
vi.mock('@/lib/email-signature-resolve', () => ({ resolveEmailSignature: vi.fn(async () => null) }))

import { sendStageEmail } from '@/lib/stage-emails'

const KC = '11111111-1111-4111-8111-111111111111'
const DEN = '22222222-2222-4222-8222-222222222222'

function seed(leadLocation: string) {
  const t = h.state.tables
  for (const k of Object.keys(t)) delete t[k]
  h.state.writes = []
  t.scheduled_stage_emails = [{ id: 's1', lead_id: 'l1', stage_email_key: 'opp_closed_job_3mo', sent_at: null, cancelled_at: null }]
  t.templates = [{ id: 'm1', legacy_id: 'opp_closed_job_3mo', location_uuid: null, name: 'Closed job 3 months', subject: 'Hello from {{location_name}}', body: 'Hi {{first_name}}, thanks from {{location_name}}.' }]
  t.leads = [{ id: 'l1', name: 'Pat Client', first_name: 'Pat', email: 'pat@example.com', location_uuid: leadLocation, assigned_to: null, marketing_opt_out: false, unsubscribe_token: 'a'.repeat(48) }]
  t.locations = [
    { id: KC, name: 'Kansas City', phone: '(816) 555-0100', lifecycle_status: 'active' },
    { id: DEN, name: 'Denver', phone: '(303) 555-0100', lifecycle_status: 'active' },
  ]
}

beforeEach(() => {
  sendEmailMock.mockClear()
  process.env.MARKETING_POSTAL_ADDRESS = '123 Hive Lane, Boulder, CO 80301'
  process.env.NEXT_PUBLIC_APP_URL = 'https://hub.example'
})

describe('a scheduled stage email is signed by the location the lead is at WHEN IT SENDS', () => {
  it('still at Kansas City → signed Kansas City', async () => {
    seed(KC)
    expect(await sendStageEmail('s1')).toEqual({ sent: true })
    const a = sendEmailMock.mock.calls[0][0]
    expect(a.locationId).toBe(KC)
    expect(a.subject).toBe('Hello from Kansas City')
  })

  it('scheduled at Kansas City, lead moved to Denver before it sends → signed Denver, never Kansas City', async () => {
    seed(DEN)
    expect(await sendStageEmail('s1')).toEqual({ sent: true })
    const a = sendEmailMock.mock.calls[0][0]
    expect(a.locationId).toBe(DEN)
    expect(a.subject).toBe('Hello from Denver')
    expect(JSON.stringify(a)).not.toContain('Kansas City')
  })

  it('a cancelled row (the move cancels it, as does Finish closing) sends nothing', async () => {
    seed(DEN)
    h.rowsOf('scheduled_stage_emails')[0].cancelled_at = '2026-12-09T00:00:00.000Z'
    expect(await sendStageEmail('s1')).toEqual({ sent: false, error: 'cancelled' })
    expect(sendEmailMock).not.toHaveBeenCalled()
  })
})

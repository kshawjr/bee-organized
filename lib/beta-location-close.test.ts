// @vitest-environment node
// Closing a location in THREE steps (FL-282, Kevin 8 Dec 2026) over an
// in-memory database that records every write. Pinned:
//   · Close location changes nothing but a date (and who) in close_record
//   · lifecycle_status is untouched until Finish closing
//   · only people whose open cards are ALL Request or Estimate are listed
//   · a person with a live job never moves, even with an estimate out
//   · past clients, nurturing, closed lost and partners never move
//   · a batch re-checks each card is still open before it sends
//   · Finish closing never moves anyone to Other
//   · Finish closing refuses while Mailchimp changes are still waiting
//   · Bee Hub clears only its own Mailchimp access, never the audience
//   · the moved person's revenue (jobs, invoices, closed cards) stays put
//   · their scheduled stage emails are cancelled, so none goes out signed by
//     the receiving owner for the departing owner's job
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { sharedFake as h } from './fake-close-db.test-helper'

vi.mock('@/lib/supabase-service', async () => ({ supabaseService: (await import('./fake-close-db.test-helper')).sharedFake.db }))
const session = vi.hoisted(() => ({ role: 'super_admin' }))
vi.mock('@/lib/supabase-server', () => ({
  createServerSupabaseClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'caller-1' } } }) },
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { id: 'caller-1', role: session.role }, error: null }) }) }) }),
  }),
}))
vi.mock('@/lib/location-close-deps', () => ({ liveCloseDeps: {} }))
vi.mock('@/lib/location-close-batch-deps', () => ({ liveBatchDeps: {} }))

import {
  finishLocationClose,
  planLocationClose,
  reopenLocation,
  startLocationReview,
  stopLocationReview,
  LOCATION_REFERENCES,
  OTHER_UUID,
  OTHER_SLUG,
} from '@/lib/location-close'
import { loadReviewList, reviewPlaceOf, skipWords } from '@/lib/location-close-review'
import { moveReviewBatch, closeReviewBatch, JOBBER_LINK_COLUMNS, MOVE_TOUCHPOINT_LABEL } from '@/lib/location-close-batch'
import { TRANSFER_IN_LABEL } from '@/lib/enquiry-exit'
const MAILCHIMP_CLEAR = {
  mailchimp_access_token: null, mailchimp_server_prefix: null, mailchimp_account_name: null, mailchimp_list_id: null, mailchimp_list_name: null,
  mailchimp_connected: false, mailchimp_connected_at: null, mailchimp_sync_live: false, mailchimp_review_done_at: null, mailchimp_first_sync_at: null,
}
import { routeByZip } from '@/lib/zip-routing'
import { POST as CLOSE_ROUTE } from '@/app/api/admin/locations/[id]/close/route'
import { GET as REVIEW_GET, POST as REVIEW_POST } from '@/app/api/admin/locations/[id]/close-review/route'

const NOW = '2026-12-08T15:00:00.000Z'
const LATER = '2026-12-09T15:00:00.000Z'
const KC = '11111111-1111-4111-8111-111111111111'
const DEN = '22222222-2222-4222-8222-222222222222'
const KC_SLUG = 'loc_kc'
const DEN_SLUG = 'loc_denver'
const SUPER = { hubUserId: 'kevin', role: 'super_admin' }
const CORP = { hubUserId: 'leslie', role: 'admin' }

const card = (id: string, client: string, stage: string, closed = false, loc = KC) =>
  ({ id, client_id: client, location_uuid: loc, stage, title: `${stage} ${id}`, created_at: '2026-11-01T00:00:00.000Z', closed_at: closed ? '2026-10-01T00:00:00.000Z' : null, total_invoiced: closed && stage === 'Closed Won' ? 900 : 0 })
const lead = (id: string, extra: any = {}) =>
  ({ id, name: `Person ${id}`, email: `${id}@example.com`, phone: '5551234567', city: 'Kansas City', state: 'MO', zip: '64101', project_type: 'organizing', location_id: KC_SLUG, location_uuid: KC, is_junk: false, archived_at: null, assigned_to: 'u-owner', inbox_dismissed_at: null, snoozed_until: null, ...extra })

function seed() {
  const t = h.state.tables
  for (const k of Object.keys(t)) delete t[k]
  h.state.writes = []
  h.state.missing = new Set()
  h.state.failRead = new Set()
  t.locations = [
    { id: KC, name: 'Kansas City', location_id: KC_SLUG, lifecycle_status: 'active', notifications_live: true, jobber_account_id: 'acct-kc', jobber_connected: true, jobber_access_token: 'tok', stripe_subscription_id: 'sub_kc', subscription_status: 'active', slack_bot_token: 'xoxb', slack_connected: true, close_record: null,
      mailchimp_connected: true, mailchimp_access_token: 'mc-secret-token', mailchimp_server_prefix: 'us21', mailchimp_account_name: 'KC Bees', mailchimp_list_id: 'list-kc', mailchimp_list_name: 'KC clients', mailchimp_sync_live: true, mailchimp_connected_at: '2026-11-01T00:00:00.000Z', mailchimp_review_done_at: '2026-11-02T00:00:00.000Z', mailchimp_first_sync_at: '2026-11-03T00:00:00.000Z' },
    { id: DEN, name: 'Denver', location_id: DEN_SLUG, lifecycle_status: 'active', notifications_live: true, jobber_account_id: 'acct-den', stripe_subscription_id: 'sub_den', subscription_status: 'active', close_record: null },
    { id: OTHER_UUID, name: 'Other', location_id: OTHER_SLUG, lifecycle_status: 'onboarding', notifications_live: true, close_record: null },
  ]
  t.location_zips = [
    { id: 'z1', zip: '64101', location_uuid: KC },
    { id: 'z2', zip: '64102', location_uuid: KC },
    { id: 'z4', zip: '80203', location_uuid: DEN },
  ]
  t.leads = [
    lead('l1', { jobber_client_id: 'jc1', jobber_request_id: 'jr1', jobber_sync_status: 'synced', jobber_synced_at: '2026-11-01T00:00:00.000Z' }), // Request; past job too
    lead('l2', { jobber_client_id: 'jc2', jobber_quote_id: 'jq2' }),   // Request + Estimate
    lead('l3', { jobber_client_id: 'jc3' }),                            // Job in Progress + Estimate → pinned
    lead('l4', { jobber_client_id: 'jc4' }),                            // Final Processing → pinned
    lead('l5', { jobber_client_id: 'jc5' }),                            // past client, no open card
    lead('l6'),                                                         // nurturing, no card
    lead('l7'),                                                         // closed lost
    lead('l9', { location_id: DEN_SLUG, location_uuid: DEN }),
  ]
  t.engagements = [
    card('e1', 'l1', 'Request'),
    card('e1c', 'l1', 'Closed Won', true),
    card('e2a', 'l2', 'Request'),
    card('e2b', 'l2', 'Estimate'),
    card('e3a', 'l3', 'Job in Progress'),
    card('e3b', 'l3', 'Estimate'),
    card('e4', 'l4', 'Final Processing'),
    card('e5', 'l5', 'Closed Won', true),
    card('e7', 'l7', 'Closed Lost', true),
    card('e9', 'l9', 'Request', false, DEN),
  ]
  t.touchpoints = [{ id: 't1', lead_id: 'l1', location_uuid: KC }, { id: 't5', lead_id: 'l5', location_uuid: KC }]
  t.lead_notes = [{ id: 'n1', lead_id: 'l1', location_uuid: KC }]
  t.lead_contacts = [{ id: 'c2', lead_id: 'l2', location_uuid: KC }]
  // Jobber mirror rows — the old account's records, and the money.
  t.quotes = [{ id: 'q2', lead_id: 'l2', location_id: KC_SLUG, jobber_quote_id: 'jq2' }]
  t.service_requests = [{ id: 'sr1', lead_id: 'l1', location_id: KC_SLUG, jobber_request_id: 'jr1' }]
  t.jobs = [{ id: 'j1', lead_id: 'l1', location_id: KC_SLUG, jobber_job_id: 'jj1' }]
  t.invoices = [{ id: 'i1', lead_id: 'l1', location_id: KC_SLUG, jobber_invoice_id: 'ji1', total: 900 }]
  t.assessments = []
  t.lead_assignees = [{ lead_id: 'l1', hub_user_id: 'u-owner' }, { lead_id: 'l5', hub_user_id: 'u-owner' }]
  t.engagement_assignees = [{ engagement_id: 'e1', hub_user_id: 'u-owner' }, { engagement_id: 'e4', hub_user_id: 'u-owner' }]
  t.partners = [{ id: 'pa1', location_id: KC, email: 'partner@example.com', deleted_at: null }]
  t.lead_drip_progress = [
    { id: 'p1', lead_id: 'l1', stopped_at: null, completed_at: null, stopped_reason: null },
    { id: 'p6', lead_id: 'l6', stopped_at: null, completed_at: null, stopped_reason: null },
    { id: 'p9', lead_id: 'l9', stopped_at: null, completed_at: null, stopped_reason: null },
  ]
  // l1's 3-month Closed Won follow-up for the departing owner's past job.
  t.scheduled_stage_emails = [
    { id: 's1', lead_id: 'l1', stage_email_key: 'opp_closed_job_3mo', sent_at: null, cancelled_at: null, cancelled_reason: null },
    { id: 's5', lead_id: 'l5', stage_email_key: 'opp_closed_job_12mo', sent_at: null, cancelled_at: null, cancelled_reason: null },
    { id: 's9', lead_id: 'l9', stage_email_key: 'opp_closed_job_3mo', sent_at: null, cancelled_at: null, cancelled_reason: null },
  ]
  t.hub_users = [
    { id: 'u-owner', location_id: KC, role: 'owner', disabled_at: null, disabled_by: null },
    { id: 'u-den', location_id: DEN, role: 'owner', disabled_at: null, disabled_by: null },
  ]
  t.pending_invites = []
  t.email_accounts = []
  t.subscription_seats = [{ id: 'seat1', location_id: KC, status: 'active', removed_at: null }]
  t.billing_invoices = [{ id: 'bi1', location_id: KC, amount_cents: 9900 }]
  t.import_jobs = []
  t.mailchimp_changes = []
  t.mailchimp_sent = []
}

const closeDeps = (over: any = {}) => ({ now: () => NOW, cancelStripeSubscription: vi.fn(async () => 'canceled'), setAuthBan: vi.fn(async () => true), ...over })
const batchDeps = (over: any = {}) => ({
  now: () => LATER,
  stopDrips: vi.fn(async (id: string, reason: string) => {
    h.rowsOf('lead_drip_progress').filter((r: any) => r.lead_id === id && !r.stopped_at && !r.completed_at).forEach((r: any) => Object.assign(r, { stopped_at: LATER, stopped_reason: reason }))
  }),
  cancelStageEmails: vi.fn(async (id: string, reason: string) => {
    h.rowsOf('scheduled_stage_emails').filter((r: any) => r.lead_id === id && !r.sent_at && !r.cancelled_at).forEach((r: any) => Object.assign(r, { cancelled_at: LATER, cancelled_reason: reason }))
  }),
  cancelWelcome: vi.fn(async () => {}),
  startDrip: vi.fn(async () => ({ enrolled: true })),
  destinationStaffed: vi.fn(async () => true),
  broadcastMoved: vi.fn(async () => true),
  sendHandover: vi.fn(async (a: any) => ({ sent: true, recipientCount: 2 })),
  ...over,
})
const byId = (table: string, id: string) => h.rowsOf(table).find((r: any) => r.id === id)
const snapshot = () => JSON.stringify(h.state.tables)
const startReview = () => startLocationReview(h.db, { locationId: KC, actor: SUPER }, { now: () => NOW })

beforeEach(() => { seed(); session.role = 'super_admin' })

// ── The enumeration ───────────────────────────────────────────
describe('what Finish closing does to each column', () => {
  it('moves nothing: no reference is a move any more, client data is history', () => {
    expect(LOCATION_REFERENCES.some((r) => (r.action as string) === 'move')).toBe(false)
    for (const t of ['leads', 'engagements', 'touchpoints', 'quotes', 'jobs', 'invoices', 'partners']) {
      expect(LOCATION_REFERENCES.filter((r) => r.table === t).every((r) => r.action === 'history' || r.action === 'keep')).toBe(true)
    }
  })
})

// ── Step 1 ────────────────────────────────────────────────────
describe('Close location (start the review)', () => {
  it('changes nothing but a date (and who) in close_record', async () => {
    const before = JSON.parse(snapshot())
    const out = await startReview()
    expect(out.status).toBe(200)
    expect(h.state.writes).toHaveLength(1)
    expect(h.state.writes[0]).toMatchObject({ table: 'locations', op: 'update' })
    expect(Object.keys(h.state.writes[0].payload)).toEqual(['close_record'])
    expect(byId('locations', KC).close_record).toEqual({ review_started_at: NOW, review_started_by: 'kevin' })
    // Every other table, and every other column of the location, is unchanged.
    const after = JSON.parse(snapshot())
    after.locations.find((l: any) => l.id === KC).close_record = null
    expect(after).toEqual(before)
  })

  it('leaves lifecycle_status alone, so drips keep sending and zips keep routing', async () => {
    await startReview()
    expect(byId('locations', KC).lifecycle_status).toBe('active')
    expect((await routeByZip('64101')).slug).toBe(KC_SLUG)
    expect(byId('lead_drip_progress', 'p1').stopped_at).toBeNull()
    expect(byId('hub_users', 'u-owner').disabled_at).toBeNull()
  })

  it('pressing it again writes nothing', async () => {
    await startReview()
    h.state.writes = []
    const out = await startLocationReview(h.db, { locationId: KC, actor: SUPER }, { now: () => LATER })
    expect(out.body.already_started).toBe(true)
    expect(h.state.writes).toEqual([])
  })

  it.each([['admin'], ['owner'], ['manager'], ['']])('role %s cannot start it — nothing written', async (role) => {
    const out = await startLocationReview(h.db, { locationId: KC, actor: { hubUserId: 'x', role } })
    expect(out.status).toBe(403)
    expect(h.state.writes).toEqual([])
  })

  it('stopping the review puts close_record back, nothing else', async () => {
    const before = snapshot()
    await startReview()
    const out = await stopLocationReview(h.db, { locationId: KC, actor: SUPER })
    expect(out.status).toBe(200)
    expect(snapshot()).toBe(before)
  })
})

// ── Step 2: who is on the list ────────────────────────────────
describe('the review list', () => {
  it('lists only people whose open cards are ALL Request or Estimate', async () => {
    const list = await loadReviewList(h.db, { id: KC })
    expect(list.people.map((p) => p.id)).toEqual(['l1', 'l2'])
    expect(list.people.find((p) => p.id === 'l2')!.cards.map((c) => c.stage).sort()).toEqual(['Estimate', 'Request'])
    // l3 (live job + estimate) and l4 (Final Processing) are pinned, not listed.
    expect(list.live_job_people).toBe(2)
    expect(list.live_job_with_request_or_estimate).toBe(1)
  })

  it('judges a person on every open card; an unknown open stage is never movable', () => {
    expect(reviewPlaceOf(['Request'])).toBe('on_list')
    expect(reviewPlaceOf(['Request', 'Estimate'])).toBe('on_list')
    expect(reviewPlaceOf(['Estimate', 'Job in Progress'])).toBe('live_job')
    expect(reviewPlaceOf(['Final Processing'])).toBe('live_job')
    expect(reviewPlaceOf(['Request', 'Closed Won'])).toBe('not_movable')
    expect(reviewPlaceOf([])).toBe('no_open_card')
  })
})

// ── Step 2: moving a batch ────────────────────────────────────
describe('moving a batch', () => {
  const move = (ids: string[], deps = batchDeps(), actor = CORP) =>
    moveReviewBatch(h.db, { locationId: KC, destinationId: DEN, leadIds: ids, actor, baseUrl: 'https://hub.example' }, deps)

  it('refuses until Close location has been pressed', async () => {
    const out = await move(['l1'])
    expect(out.status).toBe(409)
    expect(out.body.error).toBe('review_not_open')
    expect(h.state.writes).toEqual([])
  })

  it.each([['owner'], ['manager'], ['lite_user'], ['']])('role %s cannot move — nothing written', async (role) => {
    await startReview(); h.state.writes = []
    const out = await move(['l1'], batchDeps(), { hubUserId: 'x', role })
    expect(out.status).toBe(403)
    expect(h.state.writes).toEqual([])
  })

  it('moves the person and their open Request/Estimate cards, both location columns, and clears the old Jobber link', async () => {
    await startReview()
    const d = batchDeps()
    const out = await move(['l1', 'l2'], d)
    expect(out.status).toBe(200)
    expect(out.body.done!.map((x) => x.id)).toEqual(['l1', 'l2'])
    expect(out.body.skipped).toEqual([])
    for (const id of ['l1', 'l2']) {
      const l = byId('leads', id)
      expect(l).toMatchObject({ location_id: DEN_SLUG, location_uuid: DEN, assigned_to: null })
      for (const c of JOBBER_LINK_COLUMNS) expect(l[c]).toBeNull()
    }
    for (const id of ['e1', 'e2a', 'e2b']) expect(byId('engagements', id).location_uuid).toBe(DEN)
    expect(byId('touchpoints', 't1').location_uuid).toBe(DEN)
    expect(byId('lead_notes', 'n1').location_uuid).toBe(DEN)
    expect(byId('lead_contacts', 'c2').location_uuid).toBe(DEN)
    expect(h.rowsOf('lead_assignees').filter((a: any) => a.lead_id === 'l1')).toEqual([])
    expect(h.rowsOf('engagement_assignees').map((a: any) => a.engagement_id)).toEqual(['e4'])
    // The timeline says where they came from and what stays in the old Jobber.
    const tp = h.rowsOf('touchpoints').find((t: any) => t.lead_id === 'l1' && t.label === MOVE_TOUCHPOINT_LABEL)
    expect(tp).toMatchObject({ location_uuid: DEN, kind: 'system', user_id: 'leslie' })
    expect(tp.notes).toMatch(/Moved from Kansas City to Denver when Kansas City closed\. Was in Kansas City's Jobber as client jc1, request jr1/)
    expect(MOVE_TOUCHPOINT_LABEL).toBe(TRANSFER_IN_LABEL)
    // The closing location itself is untouched.
    expect(byId('locations', KC).lifecycle_status).toBe('active')
    expect(h.rowsOf('location_zips').filter((z: any) => z.location_uuid === KC)).toHaveLength(2)
  })

  it('leaves the money where it is: closed cards, jobs, invoices and Jobber mirror rows stay with the closing location', async () => {
    await startReview()
    await move(['l1', 'l2'])
    expect(byId('engagements', 'e1c')).toMatchObject({ location_uuid: KC, stage: 'Closed Won', total_invoiced: 900 })
    for (const [t, id] of [['jobs', 'j1'], ['invoices', 'i1'], ['quotes', 'q2'], ['service_requests', 'sr1']]) {
      expect(byId(t, id).location_id).toBe(KC_SLUG)
    }
  })

  it('cancels their scheduled stage emails and stops the old drip; starts the receiving drip only when active and staffed', async () => {
    await startReview()
    const d = batchDeps()
    await move(['l1'], d)
    expect(byId('scheduled_stage_emails', 's1')).toMatchObject({ cancelled_at: LATER, cancelled_reason: 'location_moved' })
    expect(byId('scheduled_stage_emails', 's5').cancelled_at).toBeNull()
    expect(byId('lead_drip_progress', 'p1')).toMatchObject({ stopped_reason: 'location_moved' })
    expect(d.startDrip).toHaveBeenCalledWith('l1', DEN)

    seed(); await startReview()
    const unstaffed = batchDeps({ destinationStaffed: vi.fn(async () => false) })
    await move(['l1'], unstaffed)
    expect(unstaffed.startDrip).not.toHaveBeenCalled()
    expect(byId('lead_drip_progress', 'p1').stopped_reason).toBe('location_moved')
  })

  it('a person with a live job never moves, even with an estimate out and even if ticked', async () => {
    await startReview(); h.state.writes = []
    const before = snapshot()
    const d = batchDeps()
    const out = await move(['l3', 'l4'], d)
    expect(out.body.done).toEqual([])
    expect(out.body.skipped!.map((s) => [s.id, s.reason])).toEqual([['l3', 'live_job'], ['l4', 'live_job']])
    expect(snapshot()).toBe(before)
    expect(d.sendHandover).not.toHaveBeenCalled()
  })

  it('past clients, nurturing and closed lost never move, even if their ids are sent', async () => {
    await startReview()
    const before = snapshot()
    const out = await move(['l5', 'l6', 'l7'])
    expect(out.body.skipped!.map((s) => s.reason)).toEqual(['no_open_card', 'no_open_card', 'no_open_card'])
    expect(snapshot()).toBe(before)
  })

  it('re-checks at the moment of sending: a card the owner closed since is skipped, with words for the screen, and left out of the email', async () => {
    await startReview()
    const list = await loadReviewList(h.db, { id: KC })
    expect(list.people.map((p) => p.id)).toContain('l1')
    // The departing owner closes l1's request after corporate ticked it.
    Object.assign(byId('engagements', 'e1'), { stage: 'Closed Lost', closed_at: '2026-12-08T16:00:00.000Z' })
    const d = batchDeps()
    const out = await move(['l1', 'l2'], d)
    expect(out.body.done!.map((x) => x.id)).toEqual(['l2'])
    expect(out.body.skipped).toEqual([{ id: 'l1', name: 'Person l1', reason: 'no_open_card', words: skipWords('no_open_card', 'Kansas City') }])
    expect(out.body.skipped![0].words).toBe('Skipped: their card was closed after you ticked it. Nothing was moved or sent.')
    expect(byId('leads', 'l1').location_uuid).toBe(KC)
    expect(byId('engagements', 'e1').location_uuid).toBe(KC)
    expect(d.sendHandover).toHaveBeenCalledTimes(1)
    expect(d.sendHandover.mock.calls[0][0].people.map((p: any) => p.id)).toEqual(['l2'])
  })

  it('a card that moved on to a live job since being ticked is skipped too', async () => {
    await startReview()
    Object.assign(byId('engagements', 'e2b'), { stage: 'Job in Progress' })
    const out = await move(['l2'])
    expect(out.body.skipped!.map((s) => s.reason)).toEqual(['live_job'])
    expect(byId('leads', 'l2').location_uuid).toBe(KC)
  })

  it('sends ONE email per batch, listing everyone who moved, and none when nobody did', async () => {
    await startReview()
    const d = batchDeps()
    const out = await move(['l1', 'l2'], d)
    expect(d.sendHandover).toHaveBeenCalledTimes(1)
    const a = d.sendHandover.mock.calls[0][0]
    expect(a.dest.id).toBe(DEN)
    expect(a.from.id).toBe(KC)
    expect(a.people.map((p: any) => [p.id, p.stages.sort().join('+')])).toEqual([['l1', 'Request'], ['l2', 'Estimate+Request']])
    expect(out.body.email).toEqual({ sent: true, recipientCount: 2 })
  })

  it('refuses the closing location itself, a closed one, and one that is closing too', async () => {
    await startReview()
    for (const [destId, err] of [[KC, 'destination_is_closing']] as const) {
      const out = await moveReviewBatch(h.db, { locationId: KC, destinationId: destId, leadIds: ['l1'], actor: CORP }, batchDeps())
      expect(out.body.error).toBe(err)
    }
    byId('locations', DEN).lifecycle_status = 'closed'
    expect((await move(['l1'])).body.error).toBe('destination_closed')
    byId('locations', DEN).lifecycle_status = 'active'
    byId('locations', DEN).close_record = { review_started_at: NOW }
    expect((await move(['l1'])).body.error).toBe('destination_closing')
    expect(byId('leads', 'l1').location_uuid).toBe(KC)
  })
})

describe('marking a batch closed', () => {
  it('closes their cards Closed Lost, reason "Location closed"; they stay as history', async () => {
    await startReview()
    const d = batchDeps()
    const out = await closeReviewBatch(h.db, { locationId: KC, leadIds: ['l2', 'l3'], actor: CORP }, d)
    expect(out.body.done!.map((x) => x.id)).toEqual(['l2'])
    expect(out.body.skipped!.map((s) => s.reason)).toEqual(['live_job'])
    for (const id of ['e2a', 'e2b']) expect(byId('engagements', id)).toMatchObject({ stage: 'Closed Lost', closed_reason: 'Location closed', location_uuid: KC })
    expect(byId('leads', 'l2').location_uuid).toBe(KC)
    expect(byId('engagements', 'e3b').stage).toBe('Estimate')
    expect(d.stopDrips).toHaveBeenCalledWith('l2', 'closed_lost')
  })
})

// ── Step 3: Finish closing ────────────────────────────────────
describe('Finish closing', () => {
  const finish = (d = closeDeps()) => finishLocationClose(h.db, { locationId: KC, actor: SUPER, dryRun: false, confirmName: ' kansas city ' }, d)

  it('refuses until the review has started — nothing written', async () => {
    const out = await finish()
    expect(out.status).toBe(409)
    expect(out.body.plan!.blockers.join(' ')).toMatch(/Press Close location first/)
    expect(h.state.writes).toEqual([])
  })

  it('never moves anyone to Other, or anywhere: every person, card, Jobber row and partner stays', async () => {
    await startReview()
    const where = () => JSON.stringify(['leads', 'engagements', 'touchpoints', 'lead_notes', 'lead_contacts', 'quotes', 'jobs', 'invoices', 'service_requests', 'partners']
      .map((t) => h.rowsOf(t).map((r: any) => [r.id, r.location_id, r.location_uuid])))
    const before = where()
    const out = await finish()
    expect(out.status).toBe(200)
    expect(where()).toBe(before)
    expect(h.rowsOf('leads').some((l: any) => l.location_uuid === OTHER_UUID || l.location_id === OTHER_SLUG)).toBe(false)
    expect(h.state.writes.some((w) => ['leads', 'engagements', 'quotes', 'jobs', 'invoices', 'partners'].includes(w.table))).toBe(false)
  })

  it('sets closed, stops every drip and stage email for everyone who stays, releases zips, switches people off', async () => {
    await startReview()
    const out = await finish()
    expect(out.body.warnings).toEqual([])
    const loc = byId('locations', KC)
    expect(loc).toMatchObject({ lifecycle_status: 'closed', notifications_live: false, jobber_account_id: null, slack_connected: false, subscription_status: 'canceled' })
    expect(loc.close_record).toMatchObject({ review_started_at: NOW, review_started_by: 'kevin', closed_at: NOW, closed_by: 'kevin', from_status: 'active', released_zips: ['64101', '64102'] })
    for (const id of ['p1', 'p6']) expect(byId('lead_drip_progress', id)).toMatchObject({ stopped_reason: 'location_closed' })
    expect(byId('lead_drip_progress', 'p9').stopped_at).toBeNull()
    for (const id of ['s1', 's5']) expect(byId('scheduled_stage_emails', id)).toMatchObject({ cancelled_reason: 'location_closed' })
    expect(byId('scheduled_stage_emails', 's9').cancelled_at).toBeNull()
    expect(byId('hub_users', 'u-owner').disabled_at).toBe(NOW)
    expect(await routeByZip('64101')).toMatchObject({ slug: OTHER_SLUG, reason: 'unmatched' })
  })

  it('the dry run writes nothing, and its counts equal what the real run does', async () => {
    await startReview(); h.state.writes = []
    const before = snapshot()
    const dry = await finishLocationClose(h.db, { locationId: KC, actor: SUPER, dryRun: true }, closeDeps())
    expect(h.state.writes).toEqual([])
    expect(snapshot()).toBe(before)
    const plan = dry.body.plan!
    expect(plan.facts).toMatchObject({ people_staying: 7, review_list_left: 2, live_job_people: 2, mailchimp_access: true })
    const real = await finish()
    expect(real.body.done).toEqual(plan.counts)
  })

  it('refuses while a Mailchimp change for a person here is waiting', async () => {
    await startReview(); h.state.writes = []
    h.rowsOf('mailchimp_changes').push({ kind: 'lead', record_id: 'l6' })
    const out = await finish()
    expect(out.status).toBe(409)
    expect(out.body.plan!.blockers.join(' ')).toMatch(/1 Mailchimp change\(s\) for this location are still waiting/)
    expect(h.state.writes).toEqual([])
  })

  it('refuses while a moved person\'s archive in this audience is waiting, and for a partner here', async () => {
    await startReview()
    h.rowsOf('mailchimp_changes').push({ kind: 'lead', record_id: 'l9' }, { kind: 'partner', record_id: 'pa1' })
    h.rowsOf('mailchimp_sent').push({ location_id: KC, records: ['lead:l9'] })
    const plan = await planLocationClose(h.db, KC, { now: () => NOW })
    expect(plan!.facts.mailchimp).toEqual({ queue_installed: true, waiting: 2 })
    // A change that belongs to another location does not block.
    seed(); await startReview()
    h.rowsOf('mailchimp_changes').push({ kind: 'lead', record_id: 'l9' })
    expect((await planLocationClose(h.db, KC))!.blockers).toEqual([])
  })

  it('refuses when the waiting list cannot be read; finishes when the queue does not exist yet', async () => {
    await startReview()
    h.state.failRead.add('mailchimp_changes')
    expect((await planLocationClose(h.db, KC))!.blockers.join(' ')).toMatch(/Couldn't check Mailchimp's waiting list/)
    h.state.failRead.clear()
    h.state.missing.add('mailchimp_changes'); h.state.missing.add('mailchimp_sent')
    const plan = await planLocationClose(h.db, KC)
    expect(plan!.blockers).toEqual([])
    expect(plan!.facts.mailchimp).toEqual({ queue_installed: false, waiting: 0 })
  })

  it('clears only Bee Hub\'s own Mailchimp access, keeps a copy without the token, and never calls Mailchimp', async () => {
    await startReview()
    const fetchSpy = vi.spyOn(globalThis, 'fetch' as any)
    const out = await finish()
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
    expect(out.body.done!.mailchimp_cleared).toBe(1)
    const loc = byId('locations', KC)
    for (const [k, v] of Object.entries(MAILCHIMP_CLEAR)) expect(loc[k]).toBe(v)
    expect(loc.close_record.mailchimp).toEqual({
      had_access_token: true, server_prefix: 'us21', account_name: 'KC Bees', list_id: 'list-kc', list_name: 'KC clients',
      sync_live: true, connected: true, connected_at: '2026-11-01T00:00:00.000Z', first_sync_at: '2026-11-03T00:00:00.000Z', cleared_at: NOW,
    })
    expect(JSON.stringify(loc.close_record)).not.toContain('mc-secret-token')
    // The Mailchimp clear is the Disconnect's own write: only the mailchimp_* columns (+ updated_at).
    const mcWrite = h.state.writes.find((w) => w.table === 'locations' && 'mailchimp_access_token' in (w.payload || {}))!
    expect(Object.keys(mcWrite.payload).sort()).toEqual([...Object.keys(MAILCHIMP_CLEAR), 'updated_at'].sort())
  })

  it('a second run finds nothing left and keeps the first run\'s record', async () => {
    await startReview()
    await finish()
    const first = byId('locations', KC).close_record.closed_at
    const again = await finishLocationClose(h.db, { locationId: KC, actor: SUPER, dryRun: false, confirmName: 'Kansas City' }, closeDeps({ now: () => LATER }))
    expect(again.status).toBe(200)
    expect(again.body.done!.zips_released).toBe(0)
    expect(byId('locations', KC).close_record.closed_at).toBe(first)
  })

  it('reopen re-enables exactly the people it switched off, and brings nobody back', async () => {
    await startReview()
    await finish()
    const r = await reopenLocation(h.db, { locationId: KC, actor: SUPER, dryRun: false, confirmName: 'Kansas City' }, closeDeps())
    expect(r.status).toBe(200)
    expect(byId('hub_users', 'u-owner').disabled_at).toBeNull()
    expect(byId('locations', KC).lifecycle_status).toBe('active')
    // A new review on a reopened location keeps the earlier record.
    await startLocationReview(h.db, { locationId: KC, actor: SUPER }, { now: () => LATER })
    expect(byId('locations', KC).close_record).toMatchObject({ review_started_at: LATER, earlier: { closed_at: NOW } })
  })

  it('Other itself cannot be closed', async () => {
    const out = await startLocationReview(h.db, { locationId: OTHER_UUID, actor: SUPER })
    expect(out.status).toBe(409)
    expect(h.state.writes).toEqual([])
  })
})

// ── The routes ────────────────────────────────────────────────
describe('routes', () => {
  const closeRoute = (body: any) => CLOSE_ROUTE({ json: async () => body } as any, { params: { id: KC } })

  it('the close route is a dry run unless mode is exactly "finish" — "close" included', async () => {
    await startReview(); h.state.writes = []
    for (const body of [{}, { mode: 'close', confirm_name: 'Kansas City' }, { mode: 'Finish', confirm_name: 'Kansas City' }]) {
      const res = await closeRoute(body)
      expect(res.status).toBe(200)
      expect((await res.json()).mode).toBe('dry_run')
    }
    expect(h.state.writes).toEqual([])
  })

  it('start_review through the route writes only close_record', async () => {
    const res = await closeRoute({ mode: 'start_review' })
    expect(res.status).toBe(200)
    expect(h.state.writes.map((w) => [w.table, Object.keys(w.payload)])).toEqual([['locations', ['close_record']]])
  })

  it('a corporate session cannot start or finish; it can read and work the review', async () => {
    session.role = 'admin'
    expect((await closeRoute({ mode: 'start_review' })).status).toBe(403)
    expect(h.state.writes).toEqual([])
    await startReview()
    const res = await REVIEW_GET({} as any, { params: { id: KC } })
    expect(res.status).toBe(200)
    const j = await res.json()
    expect(j.review_open).toBe(true)
    expect(j.people.map((p: any) => p.id)).toEqual(['l1', 'l2'])
  })

  it('an owner session cannot read or work the review', async () => {
    session.role = 'owner'
    await startReview()
    expect((await REVIEW_GET({} as any, { params: { id: KC } })).status).toBe(403)
    const res = await REVIEW_POST({ json: async () => ({ action: 'move', lead_ids: ['l1'], destination_id: DEN }), url: 'https://hub.example/x' } as any, { params: { id: KC } })
    expect(res.status).toBe(403)
    expect(byId('leads', 'l1').location_uuid).toBe(KC)
  })
})

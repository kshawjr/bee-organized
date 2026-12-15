// lib/mailchimp-switch-no-gate.test.ts
//
// Kevin, 2026-12-14: mailchimp_sync_live, his per-location hand switch, stops
// gating. Tara at Northwest Arkansas read "sending to Mailchimp isn't switched
// on", disconnected and reconnected to fix it, and Disconnect wipes the switch,
// so she landed back on the same words (FL-400).
//
// What these pin:
//   · one place answers "may Bee Hub send here?" — lib/mailchimp-rollout.ts
//     mailchimpSendingOn — and it is exactly the roll-out list;
//   · no code outside tests uses the switch as a condition any more;
//   · every place that used to ask the switch asks mailchimpSendingOn;
//   · the column is still read and shown (overview switchOn, status switch_on).
// The three locks that still stand (roll-out list, old-unsubscribe read,
// journey lock) and Northwest Arkansas's exact state are pinned on the real
// sending code in lib/mailchimp-first-push.test.ts, P1–P1c.
import { describe, it, expect, vi } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'

vi.mock('./supabase-service', () => ({ supabaseService: {} }))
vi.mock('@/lib/supabase-service', () => ({ supabaseService: {} }))

import { mailchimpSendingOn, mailchimpOpenFor, MAILCHIMP_OPEN_LOCATIONS } from './mailchimp-rollout'
import { locationReady } from './mailchimp-waiting'

const ROOT = join(__dirname, '..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')
const code = (p: string) => read(p).split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')

const NWA = 'ca048441-2f72-4f61-9430-e6e7f5fb2b23'
const TEST = 'a8fe17f6-fd16-4ed3-8730-550a65d69ad6'
const CHATTANOOGA_LIKE = '00000000-0000-4000-8000-000000000000'

describe('one answer to "may Bee Hub send here?"', () => {
  it('is the roll-out list, exactly: the four ids and nobody else', () => {
    expect(Object.keys(MAILCHIMP_OPEN_LOCATIONS).sort()).toEqual([
      '1b62628f-e3be-4024-be2d-e8179f09f740', '80ffb75d-44a9-4160-aee1-9919dd97de97', TEST, NWA,
    ].sort())
    for (const id of Object.keys(MAILCHIMP_OPEN_LOCATIONS)) expect(mailchimpSendingOn(id)).toBe(true)
    for (const id of [CHATTANOOGA_LIKE, '', null, undefined, 'loc_nwarkansas', NWA.toUpperCase()]) {
      expect(mailchimpSendingOn(id)).toBe(false)
      expect(mailchimpSendingOn(id)).toBe(mailchimpOpenFor(id))
    }
  })
})

describe('the live sync: a roll-out location can send whatever the switch says; anywhere else cannot', () => {
  const loc = (id: string, live: boolean) => ({ id, mailchimp_connected: true, mailchimp_access_token: 't', mailchimp_server_prefix: 'us1', mailchimp_list_id: 'l', mailchimp_sync_live: live, mailchimp_first_sync_at: '2026-12-11T10:43:49.673Z' })
  it('roll-out, switch off → ready', () => expect(locationReady(loc(TEST, false))).toBe(true))
  it('off the list, switch on → not ready', () => expect(locationReady(loc(CHATTANOOGA_LIKE, true))).toBe(false))
  it('roll-out, first sync not done → not ready (the set-up still has to finish)', () => expect(locationReady({ ...loc(NWA, true), mailchimp_first_sync_at: null })).toBe(false))
})

describe('no code uses the switch as a condition any more', () => {
  const files: string[] = []
  const walk = (dir: string) => {
    for (const n of readdirSync(join(ROOT, dir))) {
      const rel = join(dir, n)
      if (n === 'node_modules' || n.startsWith('.')) continue
      if (statSync(join(ROOT, rel)).isDirectory()) walk(rel)
      else if (/\.(ts|tsx|js|jsx)$/.test(n) && !/\.test\./.test(n) && !/footprint/.test(n)) files.push(rel)
    }
  }
  for (const d of ['app', 'lib', 'components']) walk(d)
  it('nothing reads it into an if, an &&, a ternary or a refusal', () => {
    const bad: string[] = []
    for (const f of files) {
      for (const line of code(f).split('\n')) {
        if (!/mailchimp_sync_live/.test(line)) continue
        // Allowed: selecting it, showing it (=== true into a display field),
        // writing it toward off on Disconnect, and the close-a-location report.
        if (/select\(|switchOn: |switch_on: |mailchimp_sync_live: false|sync_live: r\.mailchimp_sync_live|has_access:/.test(line) || /^\s*'[^']*mailchimp_sync_live[^']*'\s*$/.test(line)) continue
        bad.push(`${f}: ${line.trim()}`)
      }
    }
    expect(bad).toEqual([])
  })
  it('every place that used to ask it asks mailchimpSendingOn', () => {
    expect(code('lib/mailchimp-sync.ts')).toContain("if (!mailchimpSendingOn(loc.id)) return refuse('sync_not_enabled')")
    expect(code('lib/mailchimp-waiting.ts')).toMatch(/sendingOn\(loc\.id\)/)
    expect(code('lib/mailchimp-live.ts')).toContain('locationReady(loc, open)')
    expect(code('lib/mailchimp-overview.ts')).toContain('live: mailchimpSendingOn(loc.id), switchOn: loc.mailchimp_sync_live === true')
    expect(code('app/api/mailchimp/status/route.ts')).toContain('live: mailchimpSendingOn(target.locationUuid), switch_on: data.mailchimp_sync_live === true')
  })
  it('the owner-facing "sending isn’t switched on" lines are gone from the guided set-up', () => {
    const g = read('components/settings/MailchimpGuidedSetup.jsx')
    expect(g).not.toMatch(/Sending to Mailchimp isn.t switched on/)
    expect(g).not.toMatch(/sending to Mailchimp isn.t switched on/)
    expect(g).not.toMatch(/data-testid="mcg-not-live"|testid="mcg-not-live"/)
  })
})

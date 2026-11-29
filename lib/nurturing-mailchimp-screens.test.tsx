// @vitest-environment happy-dom
// Kevin, 2026-11-28 night — the screens:
//   · the grey Mailchimp icon is the only Mailchimp control (person record,
//     Nurturing rows and sheet, the Inbox's Closed Lost, the Nurturing Add);
//     no tick box about Mailchimp survives anywhere
//   · the three kept from the old branch: the centre "Not sent to Mailchimp"
//     dialog, the Nurturing list and count refreshing after a change, and the
//     waiting list on the Mailchimp screen
//   · the Clients screen no longer uses the word "Nurturing"
import { describe, it, expect, beforeEach, vi } from 'vitest'
import React from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { showMailchimpRefused, refusalWords } from '@/components/hive/shared/MailchimpRefusedDialog'
import MailchimpIconJs, { MailchimpIconToggle as ToggleJs } from '@/components/hive/shared/MailchimpIcon'
import CloseLostWizardJs from '@/components/hive/shared/CloseLostWizard'
import NetworkTabsJs from '@/components/network/NetworkTabs'
import NurtureAddDialogJs from '@/components/network/NurtureAddDialog'
import * as McScreen from '@/components/settings/MailchimpConnectionScreen'
import { CLIENT_STATUS_META } from '@/components/hive/shared/clientStatus'
import { loadNurturingList } from '@/lib/network/nurturing-read'

const MailchimpIcon = MailchimpIconJs as unknown as React.FC<any>
const Toggle = ToggleJs as unknown as React.FC<any>
const CloseLostWizard = CloseLostWizardJs as unknown as React.FC<any>
const NetworkTabs = NetworkTabsJs as unknown as React.FC<any>
const NurtureAddDialog = NurtureAddDialogJs as unknown as React.FC<any>
const WaitingPeople = (McScreen as any).WaitingPeople as React.FC<any>
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
const TEST_LOC = 'a8fe17f6-fd16-4ed3-8730-550a65d69ad6'
const KC = '11111111-1111-4111-8111-111111111111'
const LIVE = { sent: false, outcome: 'signup_flows_live', words: 'Not sent to Mailchimp: a welcome journey is switched on in Mailchimp, and it would email them. Pause it first.', flows: ['Welcome new subscribers'] }

const mount = async (ui: React.ReactElement) => {
  const host = document.createElement('div'); document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(ui) })
  return { host, done: async () => { await act(async () => root.unmount()); host.remove() } }
}
const click = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)) })
const dialog = () => document.querySelector('[data-mailchimp-refused]')
const set = (sel: string, v: string) => act(async () => {
  const el = document.querySelector(sel) as HTMLInputElement
  Object.getOwnPropertyDescriptor((globalThis as any).window.HTMLInputElement.prototype, 'value')!.set!.call(el, v)
  el.dispatchEvent(new Event('input', { bubbles: true }))
})
beforeEach(() => { document.body.innerHTML = '' })

describe('the Mailchimp icon on a person', () => {
  const pat = { id: 'L1', name: 'Pat Lee', email: 'pat@example.com', mailchimp_choice: null, mailchimp_status: 'subscribed' }
  it('lit when in Mailchimp; a press greys it (out: true) and says so — Mailchimp only', async () => {
    const asked: any[] = []
    const f = async (u: string, i: any) => { asked.push([u, JSON.parse(i.body)]); return { ok: true, status: 200, json: async () => ({ ok: true, out: true, archived: true }) } }
    const w = await mount(<MailchimpIcon person={pat} locationId={TEST_LOC} fetchImpl={f} showLabel />)
    const btn = () => w.host.querySelector('[data-testid="mailchimp-icon"]')!
    expect(btn().getAttribute('data-lit')).toBe('true')
    expect(btn().getAttribute('aria-label')).toBe('Mailchimp: In Mailchimp')
    await click(btn())
    expect(asked).toEqual([['/api/leads/L1/mailchimp-icon', { out: true, how: 'icon' }]])
    expect(btn().getAttribute('data-lit')).toBe('false')
    expect(w.host.textContent).toContain('Out of Mailchimp')
    await w.done()
  })
  it('lighting it again when Mailchimp refuses shows the centre dialog', async () => {
    const f = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, out: false, mailchimp: LIVE }) })
    const w = await mount(<MailchimpIcon person={{ ...pat, mailchimp_choice: 'out' }} locationId={TEST_LOC} fetchImpl={f} />)
    await click(w.host.querySelector('[data-testid="mailchimp-icon"]')!)
    expect(dialog()).not.toBeNull()
    expect(dialog()!.textContent).toContain('Pat Lee was not sent to Mailchimp.')
    expect(dialog()!.querySelector('[data-later]')!.textContent).toContain('keep trying every hour for 30 days')
    await w.done()
  })
  it('said no to marketing, or no email: cannot be pressed', async () => {
    const w = await mount(<><MailchimpIcon person={{ ...pat, marketing_opt_out: true }} locationId={TEST_LOC} /><MailchimpIcon person={{ ...pat, id: 'L2', email: '' }} locationId={TEST_LOC} /></>)
    for (const b of Array.from(w.host.querySelectorAll('[data-testid="mailchimp-icon"]'))) expect((b as HTMLButtonElement).disabled).toBe(true)
    await w.done()
  })
  it('not shown where Mailchimp is not open (every location but Test Location before roll-out)', async () => {
    const w = await mount(<><MailchimpIcon person={pat} locationId={KC} /><Toggle locationId={KC} /></>)
    expect(w.host.innerHTML).toBe('')
    await w.done()
  })
  it('appears on the person record, the Nurturing rows and sheet, the Inbox close and the Add', () => {
    expect(readFileSync('components/hive/ClientProfile.jsx', 'utf8')).toMatch(/<MailchimpIcon readOnly=\{readOnly\} size=\{24\} locationId=\{c\.location_uuid\}/)
    expect(readFileSync('components/network/NurturingScreen.jsx', 'utf8')).toContain('<MailchimpIcon person={r} locationId={locationId}')
    expect(readFileSync('components/network/NurtureSheet.jsx', 'utf8')).toContain('<MailchimpIcon person={p} locationId={p.locationId}')
    expect(readFileSync('components/hive/InboxScreen.jsx', 'utf8')).toContain('mailchimpFor={{ locationId: closeLostFor.locationId, email: closeLostFor.email }}')
    expect(readFileSync('components/network/NurtureAddDialog.jsx', 'utf8')).toContain('<MailchimpIconToggle locationId={locationId}')
  })
})

describe('closed lost from the Inbox: the icon is right there', () => {
  const run = async (reason: string, grey: boolean) => {
    const asked: Array<{ url: string; body: any }> = []
    ;(globalThis as any).fetch = async (url: string, init: any = {}) => {
      asked.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null })
      return { ok: true, status: 200, json: async () => ({ id: 'e1', stage: 'Closed Lost', engagement: { id: 'e1' } }) }
    }
    let closed = false
    const w = await mount(<CloseLostWizard engagementId="e1" leadId="L1" reasons={[reason]} mailchimpFor={{ locationId: TEST_LOC, email: 'pat@example.com' }} onClosed={() => { closed = true }} />)
    const btn = (t: string) => Array.from(w.host.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === t)!
    const toggle = w.host.querySelector('[data-testid="mailchimp-toggle"]')
    if (grey) await click(toggle!)
    await click(btn('Next')); await click(btn('Close as lost'))
    await w.done()
    return { asked, closed, toggle }
  }
  it('lit by default: closing sends no Mailchimp request at all (the hourly adds send them)', async () => {
    const r = await run('Price too high', false)
    expect(r.toggle).not.toBeNull()
    expect(r.closed).toBe(true)
    expect(r.asked.some((a) => a.url.includes('mailchimp'))).toBe(false)
  })
  it('greyed in the moment (a bad phone, bad details): saved after the close, as closed_lost', async () => {
    const r = await run('Could not reach', true)
    expect(r.closed).toBe(true)
    const mc = r.asked.filter((a) => a.url.includes('mailchimp-icon'))
    expect(mc).toEqual([{ url: '/api/leads/L1/mailchimp-icon', body: { out: true, how: 'closed_lost' } }])
    // after the close, never before it
    expect(r.asked.findIndex((a) => a.url.includes('mailchimp-icon'))).toBeGreaterThan(r.asked.findIndex((a) => /engagements/.test(a.url)))
  })
  it('Junk Lead: no icon (they reach neither list)', async () => {
    const r = await run('Junk Lead', false)
    expect(r.toggle).toBeNull()
  })
})

describe('the Nurturing Add: no Mailchimp box, the icon instead', () => {
  it('grey the icon and the Add carries mailchimp_out: true; there is no Mailchimp checkbox', async () => {
    let body: any = null
    const f = async (_u: string, i: any) => { body = JSON.parse(i.body); return { ok: true, status: 201, json: async () => ({ ok: true, id: 'p2' }) } }
    const w = await mount(<NurtureAddDialog locationId={TEST_LOC} locationName="Test Location" fetchImpl={f} />)
    expect(document.querySelector('[data-box="mailchimp"]')).toBeNull()
    expect(Array.from(document.querySelectorAll('input[type="checkbox"]')).map((x) => x.closest('[data-box]')?.getAttribute('data-box'))).toEqual(['welcome'])
    await set('[data-field="first"]', 'Morgan'); await set('[data-field="email"]', 'morgan@example.com')
    await click(document.querySelector('[data-testid="mailchimp-toggle"]')!)
    await click(document.querySelector('[data-act="add"]')!)
    expect(body).toMatchObject({ first_name: 'Morgan', mailchimp_out: true, send_welcome: false })
    expect(body).not.toHaveProperty('send_mailchimp')
    await w.done()
  })
})

describe('no tick box about Mailchimp survives anywhere', () => {
  // Kevin: "Leave the setup screen's per-person ticks as they are." Those three
  // set-up screens are the only files allowed a checkbox near Mailchimp.
  const SETUP = new Set(['components/settings/MailchimpReviewScreen.jsx', 'components/settings/MailchimpImportScreen.jsx', 'components/settings/MailchimpGuidedSetup.jsx'])
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.(jsx|tsx)$/.test(n) ? [p] : [] })
  // The Sync now confirmation's one-by-one tag ticks (FL-75: a tag that starts
  // a live journey is held back unless the owner says yes to it) belong to the
  // set-up's own sending, not to a person, and stay as they were on main.
  const SYNC_NOW_TAG_TICKS = 'components/settings/MailchimpConnectionScreen.jsx'
  it('no checkbox outside the set-up screens has Mailchimp in its own label', () => {
    const hits: string[] = []
    for (const f of walk('components').filter((x) => !SETUP.has(x))) {
      const src = readFileSync(f, 'utf8')
      for (const m of Array.from(src.matchAll(/type=["']checkbox["']/g))) {
        const from = src.lastIndexOf('<label', m.index!), to = src.indexOf('</label>', m.index!)
        const label = from >= 0 && to > m.index! ? src.slice(from, to) : src.slice(Math.max(0, m.index! - 200), m.index! + 200)
        if (/mailchimp/i.test(label)) hits.push(`${f}:${src.slice(0, m.index!).split('\n').length}`)
      }
    }
    expect(hits.filter((h) => !h.startsWith(SYNC_NOW_TAG_TICKS))).toEqual([])
    // that one is the tag ticks and nothing else: one checkbox, on main already
    expect(readFileSync(SYNC_NOW_TAG_TICKS, 'utf8').match(/type="checkbox"/g)).toHaveLength(1)
  })
  it('the old boxes are gone: no nurture box, no Send to Jobber box, no "Send to Mailchimp" label', () => {
    for (const f of walk('components')) {
      const s = readFileSync(f, 'utf8')
      expect(s, f).not.toMatch(/NurtureBoxField|data-box="mailchimp"|Add them to Nurturing and Mailchimp|>Send to Mailchimp</)
    }
  })
})

describe('kept: the Nurturing list and count refresh themselves after the Add', () => {
  it('the screen asks for both afresh once, and shows the new person and the new count', async () => {
    const asked: string[] = []
    let added = false
    const row = (id: string, name: string) => ({ id, name, email: `${id}@example.com`, phone: null, city: null, zip: null, createdAt: '2026-11-28T10:00:00Z', needsContactInfo: false, lastActivity: null, noMarketing: false })
    ;(globalThis as any).fetch = async (url: string) => {
      const u = String(url); asked.push(u)
      const j = (b: any, s = 200) => ({ ok: s < 400, status: s, json: async () => b })
      if (u.startsWith('/api/network/counts')) return j({ network: 0, nurturing: added ? 2 : 1 })
      if (u.startsWith('/api/network/nurturing/add')) { added = true; return j({ ok: true, id: 'p2' }, 201) }
      if (u.startsWith('/api/network/nurturing')) {
        const rows = added && u.includes('fresh=1') ? [row('p1', 'Pat Lee'), row('p2', 'Morgan Ellis')] : [row('p1', 'Pat Lee')]
        return j({ location: { id: TEST_LOC, name: 'Test Location' }, excluded: false, counts: { nurturing: rows.length, needsContactInfo: 0, hadQuoteOrAssessment: 0 }, total: rows.length, page: 0, size: 25, sort: 'az', rows, tags: [] })
      }
      return j({})
    }
    const t = await mount(<NetworkTabs locationId={TEST_LOC} locationName="Test Location" startOnNurturing />)
    await settle()
    expect(t.host.textContent).not.toContain('Morgan Ellis')
    expect(t.host.querySelector('[data-tab-count="nurture"]')!.textContent).toBe('(1)')
    asked.length = 0
    await click(t.host.querySelector('[data-act="nurture-add"]')!)
    await set('[data-field="first"]', 'Morgan'); await set('[data-field="email"]', 'morgan@example.com')
    await click(document.querySelector('[data-act="add"]')!)
    await settle()
    expect(t.host.textContent).toContain('Morgan Ellis')
    expect(t.host.querySelector('[data-tab-count="nurture"]')!.textContent).toBe('(2)')
    expect(asked.filter((u) => u.startsWith('/api/network/nurturing?')).every((u) => u.includes('fresh=1'))).toBe(true)
    expect(asked.find((u) => u.startsWith('/api/network/counts'))).toContain('fresh=1')
    await t.done()
  })
  it('the server: fresh reads afresh and keeps the new answer; without it the minute-old copy is used', async () => {
    let reads = 0
    const db: any = { from: (table: string) => {
      const q: any = { select: () => q, eq: () => q, is: () => q, not: () => q, lt: () => q, order: () => q, maybeSingle: async () => ({ data: null, error: null }),
        range: async () => { if (table === 'leads') reads++; return { data: [], error: null } },
        then: (ok: any) => Promise.resolve({ count: 0, data: [], error: null }).then(ok) }
      return q
    } }
    const loc = { id: 'loc-fresh-test', slug: 'loc_fresh', name: 'X' }
    await loadNurturingList(db, loc); const a = reads
    await loadNurturingList(db, loc); expect(reads).toBe(a)
    await loadNurturingList(db, loc, { refresh: true }); expect(reads).toBeGreaterThan(a)
    const b = reads
    await loadNurturingList(db, loc); expect(reads).toBe(b)
  })
})

describe('kept: the centre dialog stays until "Got it"', () => {
  it('stays on screen a minute later, a tap on the background does not close it, Got it does', async () => {
    vi.useFakeTimers()
    await act(async () => { showMailchimpRefused({ name: 'Sophie Stephens', did: null, result: LIVE }) })
    expect(dialog()!.getAttribute('role')).toBe('alertdialog')
    await act(async () => { vi.advanceTimersByTime(60_000) })
    await click(dialog()!)
    expect(dialog()).not.toBeNull()
    await click(document.querySelector('[data-act="got-it"]')!)
    expect(dialog()).toBeNull()
    vi.useRealTimers()
  })
  it('names the journey and what to do', () => {
    const w = refusalWords({ name: 'Sophie Stephens', did: null, result: LIVE })
    expect(w.why).toContain('“Welcome new subscribers”')
    expect(w.todo).toContain('pause that journey in Mailchimp')
  })
})

describe('kept: the waiting list on the Mailchimp screen', () => {
  const people = [
    { id: 'L1', name: 'Sophie Stephens', email: 'sophie@example.com', state: 'waiting', reason: 'signup_flows_live', why: 'A welcome journey is switched on in Mailchimp, and it would email them. Pause it first.', since: '2026-11-28T12:00:00Z', giveUpAt: '2026-12-28T12:00:00.000Z' },
    { id: 'L2', name: 'Pat Lee', email: 'pat@example.com', state: 'gave_up', reason: 'mailchimp_unreadable', why: 'Mailchimp could not be checked just now.', since: '2026-10-20T12:00:00Z', giveUpAt: '2026-11-19T12:00:00.000Z' },
  ]
  it('the count, then each person with why and the day Bee Hub stops (one GET)', async () => {
    const asked: any[] = []
    const w = await mount(<WaitingPeople locationId={TEST_LOC} doFetch={async (u: string, i: any) => { asked.push([u, i]); return { ok: true, status: 200, json: async () => ({ people }) } }} />)
    await settle()
    expect(w.host.querySelector('[data-testid="mc-waiting-line"]')!.textContent).toBe('1 person waiting to go to Mailchimp')
    expect(w.host.textContent).toContain('past your Inbox')
    await click(w.host.querySelector('[data-testid="mc-waiting-toggle"]')!)
    const rows = Array.from(w.host.querySelectorAll('[data-testid="mc-waiting-person"]'))
    expect(rows[0].textContent).toContain('Pause the journey in Mailchimp and they go within the hour.')
    expect(rows[0].textContent).toContain('Bee Hub tries again every hour until December 28, 2026, then stops.')
    expect(rows[1].textContent).toContain('Bee Hub stopped trying on November 19, 2026. They were not sent.')
    expect(asked).toHaveLength(1); expect(asked[0][1]?.method).toBeUndefined()
    await w.done()
  })
  it('nobody waiting → nothing on screen', async () => {
    const w = await mount(<WaitingPeople locationId={TEST_LOC} doFetch={async () => ({ ok: true, status: 200, json: async () => ({ people: [] }) })} />)
    await settle()
    expect(w.host.querySelector('[data-testid="mc-waiting"]')).toBeNull()
    await w.done()
  })
})

describe('the Clients screen no longer says "Nurturing"; only the tab does', () => {
  it('no Clients band is labelled Nurturing, and Past client keeps its label', () => {
    expect(Object.values(CLIENT_STATUS_META).map((m: any) => m.label)).not.toContain('Nurturing')
    expect((CLIENT_STATUS_META as any).Nurturing.label).toBe('Not active')
    expect((CLIENT_STATUS_META as any).Past.label).toBe('Past client')
  })
  it('so the Clients "Nurturing" group and the Nurturing tab can no longer disagree: there is one Nurturing, the tab\'s', () => {
    const list = readFileSync('components/hive/ClientGroupedList.jsx', 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n')
    // the only owner-facing "Nurturing" left on the Clients list is the pointer to the tab
    expect(list.match(/>[^<{]*Nurturing[^<{]*</g) || []).toEqual(['>\n                  Open Nurturing clients\n                <'])
  })
})

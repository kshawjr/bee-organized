// @vitest-environment happy-dom
//
// FL-282 follow-up (Kevin, 2026-12-09): a closed location reads as Closed.
// Before this, lifecycle_status 'closed' fell through to 'active' in the page
// load (app/_hub-page.tsx), so Reno (closed 30 Oct) and Denver (closed on the
// preview) showed "Active" in the admin sheet's badge and lists, and the
// status picker had nothing to light up. Pinned:
//   · the page load maps 'closed' to its own status, ahead of everything else
//   · the sheet's badge says Closed
//   · the picker lights Closed and can't be used to pick it, or anything else
//     while closed (only Finish closing closes; only Reopen reopens)
//   · an open location still can't pick Closed by hand
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'

beforeAll(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost:54321'
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-anon-key'
})
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

import * as Hub from '@/components/BeeHub'
// BeeHub.d.ts does not declare this export; it is there at run time.
const LocationDetailSheet = (Hub as any).LocationDetailSheet

const BASE = {
  id: 'loc-reno-uuid', locationId: 'loc_reno', name: 'Reno', state: 'NV', owner: null,
  subscription_status: 'canceled', payment_source: 'direct', paid_through_date: null, billing_notes: null,
  revenue: 0, collected: 0, leads: 0, address: '', phone: '', seatCount: 0, seatLines: [],
}
const CLOSED = { ...BASE, crmStatus: 'closed', lifecycle_status: 'closed' }
const OPEN = { ...BASE, crmStatus: 'active', lifecycle_status: 'active', subscription_status: 'active' }

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  ;(globalThis as any).fetch = vi.fn(async (url: string) => ({ ok: true, json: async () => (String(url).includes('owner-status') ? { owners: [], pending_invite: null, count: 0 } : []) }))
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container)
})
afterEach(() => { act(() => root.unmount()); container.remove() })

const open = async (loc: any, onStatusChange = vi.fn()) => {
  await act(async () => { root.render(<LocationDetailSheet loc={loc} role="super_admin" onClose={() => {}} onStatusChange={onStatusChange} />) })
  const settings = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Settings')!
  await act(async () => { settings.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
  return onStatusChange
}
const pickerButton = (label: string) =>
  Array.from(container.querySelectorAll('button[aria-pressed]')).find((b) => b.textContent?.includes(label)) as HTMLButtonElement
const click = async (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })

describe('the page load', () => {
  it("maps lifecycle_status 'closed' to Closed, ahead of every other rule", () => {
    const src = readFileSync(join(process.cwd(), 'app/_hub-page.tsx'), 'utf8')
    const block = src.slice(src.indexOf('const crmStatus ='), src.indexOf("'active'\n", src.indexOf('const crmStatus =')))
    expect(block.split('\n')[1].trim()).toBe("lifecycle === 'closed'                ? 'closed'")
  })
})

describe('the admin sheet for a closed location', () => {
  it('the header badge says Closed, not Active', async () => {
    await open(CLOSED)
    const header = container.textContent || ''
    expect(header).toContain('🔒 Closed')
    expect(header).not.toContain('✅ Active')
  })

  it('the picker lights Closed, offers all five, and none can be pressed', async () => {
    const onStatusChange = await open(CLOSED)
    const labels = ['Active', 'Onboarding', 'Past Due', 'Inactive', 'Closed']
    for (const l of labels) expect(pickerButton(l), l).toBeTruthy()
    expect(pickerButton('Closed').getAttribute('aria-pressed')).toBe('true')
    for (const l of labels) {
      expect(pickerButton(l).disabled, l).toBe(true)
      await click(pickerButton(l))
    }
    expect(onStatusChange).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Closed by Finish closing. To open it again, use Reopen in Close this location.')
  })
})

describe('the admin sheet for an open location', () => {
  it('Closed is shown but cannot be picked by hand; the others still work as before', async () => {
    const onStatusChange = await open(OPEN)
    expect(pickerButton('Active').getAttribute('aria-pressed')).toBe('true')
    expect(pickerButton('Closed').disabled).toBe(true)
    await click(pickerButton('Closed'))
    expect(onStatusChange).not.toHaveBeenCalled()
    await click(pickerButton('Inactive'))
    expect(onStatusChange).toHaveBeenCalledWith('loc-reno-uuid', 'inactive')
  })
})

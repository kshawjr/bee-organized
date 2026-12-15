// @vitest-environment happy-dom
//
// THE HELP SECTION, AS SEEN.
//
//   · an owner sees published items and no plus buttons anywhere
//   · a corporate user and a super admin see the plus buttons (canEdit is
//     what BeeHub passes for those two roles; the routes test pins the
//     server side of the same gate)
//   · a draft item is invisible to an owner (the server never sends it) and
//     visible, marked Draft, to its author
//   · an item renders with a video, and with a screenshot instead
//   · the ask strip carries the topic through to the feedback form — type
//     preselected, breadcrumb in the description, entry id in the context
//   · My requests shows the same items and threads it does today — the
//     owner screen, from the same route, with the same reply text
//   · ?tab=requests lands on My requests
import { describe, it, expect, vi, afterEach } from 'vitest'
import React from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

import HelpScreen from '@/components/help/HelpScreen'
import { CurrentUserContext } from '@/components/hive/shared/currentUserContext'

const node = (over: any) => ({
  id: 'x', kind: 'item', parent_id: null, position: 0, title: 'Row', status: 'published', deleted_at: null,
  steps: '', media_kind: null, media_path: null, media_url: null, lead: null, callout: null, icon: null, children: [], ...over,
})
const video = node({ id: 'i1', kind: 'item', parent_id: 't1', title: 'Turn on alerts', lead: 'Get a text the moment a lead lands.', media_kind: 'video', media_path: 'video/a.mp4', media_url: 'https://p.supabase.co/storage/v1/object/public/help-media/video/a.mp4', steps: '1) Open Settings\n2) Tap Notifications\n\nNote: do this once.', callout: 'Only the assignee is told.' })
const shot = node({ id: 'i2', kind: 'item', parent_id: 't1', title: 'Find the inbox', position: 1, media_kind: 'image', media_path: 'image/b.png', media_url: 'https://p.supabase.co/storage/v1/object/public/help-media/image/b.png', steps: '' })
const draft = node({ id: 'i3', kind: 'item', parent_id: 't1', title: 'Half written', position: 2, status: 'draft' })
const topic = (children: any[]) => node({ id: 't1', kind: 'topic', parent_id: 's1', title: 'Connect Jobber', children })
const section = (children: any[]) => node({ id: 's1', kind: 'section', title: 'Getting started', icon: '🚀', children })

// What the SERVER sends each role — the owner payload has no draft in it.
const OWNER_TREE = { sections: [section([topic([video, shot])])], deleted: [], canEdit: false }
const EDITOR_TREE = { sections: [section([topic([video, shot, draft])])], deleted: [{ id: 'i9', kind: 'item', title: 'Old one', deleted_at: '2026-09-01T00:00:00Z' }], canEdit: true }

function stubFetch(routes: Record<string, any>) {
  const f = vi.fn(async (url: any, init?: any) => {
    const u = String(url)
    for (const [prefix, payload] of Object.entries(routes)) {
      if (u.startsWith(prefix)) return { ok: true, status: 200, json: async () => (typeof payload === 'function' ? payload(u, init) : payload) } as any
    }
    return { ok: true, status: 200, json: async () => ({}) } as any
  })
  ;(globalThis as any).fetch = f
  return f
}

async function mount(el: React.ReactNode) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(el) })
  await act(async () => { await Promise.resolve() })
  return { host, unmount: async () => { await act(async () => root.unmount()); host.remove() } }
}
const click = async (el: Element | null) => { expect(el, 'element to click').toBeTruthy(); await act(async () => { (el as HTMLElement).click() }) }
const asUser = (id: string, el: React.ReactNode) => <CurrentUserContext.Provider value={{ id, email: 'x@y.com' } as any}>{el}</CurrentUserContext.Provider>
const plusButtons = (host: HTMLElement) => Array.from(host.querySelectorAll('[data-help-add]')).map(b => b.getAttribute('data-help-add'))

afterEach(() => { vi.restoreAllMocks(); window.history.replaceState({}, '', '/help') })

// ─── who sees the plus buttons ─────────────────────────────────────

describe('an owner', () => {
  it('sees published items and no plus buttons anywhere — section list, section, item', async () => {
    stubFetch({ '/api/help/entries': OWNER_TREE })
    const { host, unmount } = await mount(<HelpScreen canEdit={false} role="franchise" franchiseRole="owner" />)
    expect(host.textContent).toContain('Getting started')
    expect(host.textContent).toContain('2 items')
    expect(plusButtons(host)).toEqual([])
    expect(host.querySelector('[aria-label^="Edit "]')).toBeNull()
    expect(host.querySelector('[aria-label^="Move "]')).toBeNull()
    expect(host.querySelector('[aria-label^="More for "]')).toBeNull()
    expect(host.querySelector('[data-help-recently-deleted]')).toBeNull()
    expect(host.textContent).not.toContain('Recently deleted')

    await click(host.querySelector('[data-help-section="s1"]'))
    expect(host.querySelector('[aria-label^="More for "]')).toBeNull()
    expect(host.textContent).toContain('Connect Jobber')
    expect(host.textContent).toContain('Turn on alerts')
    expect(host.textContent).not.toContain('Half written')
    expect(host.textContent).not.toContain('Draft')
    expect(plusButtons(host)).toEqual([])

    await click(host.querySelector('[data-help-item-row="i1"]'))
    expect(host.querySelector('[data-help-item="i1"]')).toBeTruthy()
    expect(plusButtons(host)).toEqual([])
    expect(host.querySelector('[aria-label^="Edit "]')).toBeNull()
    await unmount()
  })
})

describe('a corporate user and a super admin', () => {
  for (const who of ['corporate', 'super_admin']) {
    it(`${who} sees the plus buttons at every level, and the draft marked Draft`, async () => {
      stubFetch({ '/api/help/entries': EDITOR_TREE })
      const { host, unmount } = await mount(<HelpScreen canEdit role={who} franchiseRole="owner" />)
      expect(plusButtons(host)).toEqual(['Add section'])
      // one ··· per row, and nothing loose beside it
      expect(host.querySelector('[aria-label="More for Getting started"]')).toBeTruthy()
      expect(host.querySelector('[aria-label^="Edit "]')).toBeNull()
      expect(host.querySelector('[aria-label^="Move "]')).toBeNull()
      // the soft-deleted row is offered back, under Recently deleted
      expect(host.querySelector('[data-help-recently-deleted]')?.textContent).toContain('Recently deleted')
      expect(host.textContent).toContain('Old one')
      expect(host.textContent).toContain('Restore')

      await click(host.querySelector('[data-help-section="s1"]'))
      expect(plusButtons(host)).toEqual(['Add item', 'Add topic'])
      expect(host.textContent).toContain('Half written')
      expect(host.textContent).toContain('Draft')
      expect(Array.from(host.querySelectorAll('[aria-label^="More for "]')).map(b => b.getAttribute('aria-label')))
        .toEqual(['More for Connect Jobber', 'More for Turn on alerts', 'More for Find the inbox', 'More for Half written'])
      expect(host.querySelector('[aria-label^="Edit "]')).toBeNull()
      expect(host.querySelector('[aria-label^="Move "]')).toBeNull()
      // the item's own page keeps the pencil for its full content
      await click(host.querySelector('[data-help-item-row="i1"]'))
      expect(host.querySelector('[aria-label="Edit Turn on alerts"]')).toBeTruthy()
      await unmount()
    })
  }

  it('the plus button opens the add sheet with the breadcrumb, and Publish / Save as draft', async () => {
    stubFetch({ '/api/help/entries': EDITOR_TREE })
    const { host, unmount } = await mount(<HelpScreen canEdit role="super_admin" />)
    await click(host.querySelector('[data-help-section="s1"]'))
    await click(host.querySelector('[data-help-add="Add item"]'))
    const text = document.body.textContent || ''
    expect(text).toContain('Add item')
    expect(text).toContain('Getting started › Connect Jobber')
    expect(text).toContain('Publish')
    expect(text).toContain('Save as draft')
    expect(text).toContain('Add video')
    expect(text).toContain('Add screenshot')
    // every typed field is 16px — iOS must not zoom
    for (const f of Array.from(document.body.querySelectorAll('input[type="text"], input:not([type]), textarea'))) {
      expect((f as HTMLElement).style.fontSize).toBe('16px')
    }
    await unmount()
  })

  it('Move up in the ··· menu posts a move and reloads', async () => {
    const f = stubFetch({ '/api/help/entries': EDITOR_TREE })
    const { host, unmount } = await mount(<HelpScreen canEdit role="super_admin" />)
    await click(host.querySelector('[data-help-section="s1"]'))
    const loadsBefore = f.mock.calls.filter(c => String(c[0]) === '/api/help/entries').length
    await click(host.querySelector('[aria-label="More for Find the inbox"]'))
    await click(menuItem('Move up'))
    await act(async () => { await Promise.resolve() })
    const move = f.mock.calls.find(c => String(c[0]).endsWith('/api/help/entries/i2/move'))
    expect(move).toBeTruthy()
    expect(JSON.parse(move![1].body)).toEqual({ direction: 'up' })
    expect(f.mock.calls.filter(c => String(c[0]) === '/api/help/entries').length).toBe(loadsBefore + 1)
    await unmount()
  })
})

// ─── the ··· menu (FL-420) ─────────────────────────────────────────

const menuItem = (label: string) => Array.from(document.body.querySelectorAll('[role="menuitem"]')).find(b => b.textContent === label) || null
const menuLabels = () => Array.from(document.body.querySelectorAll('[role="menuitem"]')).map(b => `${b.textContent}${(b as HTMLButtonElement).disabled ? ' (off)' : ''}`)
const bodyButton = (label: string) => Array.from(document.body.querySelectorAll('button')).find(b => b.textContent === label) || null
const TWO_SECTIONS = {
  ...EDITOR_TREE,
  sections: [
    section([topic([video, shot, draft])]),
    node({ id: 's2', kind: 'section', title: 'Integrations', icon: '🔌', position: 1, children: [
      node({ id: 't2', kind: 'topic', parent_id: 's2', title: 'Slack', children: [] }),
    ] }),
  ],
}

describe('the ··· menu', () => {
  it('holds Move up, Move down, Move to, Rename, Delete — and a section has no Move to', async () => {
    stubFetch({ '/api/help/entries': TWO_SECTIONS })
    const { host, unmount } = await mount(<HelpScreen canEdit role="super_admin" />)
    await click(host.querySelector('[aria-label="More for Getting started"]'))
    expect(menuLabels()).toEqual(['Move up (off)', 'Move down', 'Rename', 'Delete'])
    await click(host.querySelector('[aria-label="More for Getting started"]'))   // the ··· again closes it

    await click(host.querySelector('[data-help-section="s1"]'))
    await click(host.querySelector('[aria-label="More for Connect Jobber"]'))
    expect(menuLabels()).toEqual(['Move up (off)', 'Move down (off)', 'Move to another section…', 'Rename', 'Delete'])
    await click(host.querySelector('[aria-label="More for Connect Jobber"]'))

    await click(host.querySelector('[aria-label="More for Half written"]'))
    expect(menuLabels()).toEqual(['Move up', 'Move down (off)', 'Move to another topic…', 'Rename', 'Delete'])
    await unmount()
  })

  it('opening the menu — by click or by Enter — does not open the row behind it', async () => {
    stubFetch({ '/api/help/entries': TWO_SECTIONS })
    const { host, unmount } = await mount(<HelpScreen canEdit role="super_admin" />)
    await click(host.querySelector('[aria-label="More for Getting started"]'))
    expect(host.querySelector('[data-help-section="s1"]')).toBeTruthy() // still on the section list
    await act(async () => {
      host.querySelector('[aria-label="More for Getting started"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(host.querySelector('[data-help-section="s1"]')).toBeTruthy()
    await unmount()
  })

  it('Move to another topic lists every topic under its section, marks Here now, and posts the new parent', async () => {
    const f = stubFetch({ '/api/help/entries': TWO_SECTIONS })
    const { host, unmount } = await mount(<HelpScreen canEdit role="super_admin" />)
    await click(host.querySelector('[data-help-section="s1"]'))
    await click(host.querySelector('[aria-label="More for Turn on alerts"]'))
    await click(menuItem('Move to another topic…'))
    const list = document.body.querySelector('[data-help-move-list]')!
    expect(list.textContent).toContain('🚀 Getting started')
    expect(list.textContent).toContain('🔌 Integrations')
    const here = document.body.querySelector('[data-help-dest="t1"]') as HTMLButtonElement
    expect(here.disabled).toBe(true)
    expect(here.textContent).toContain('Here now')
    await click(document.body.querySelector('[data-help-dest="t2"]'))
    await act(async () => { await Promise.resolve() })
    const call = f.mock.calls.find(c => String(c[0]).endsWith('/api/help/entries/i1/move'))
    expect(JSON.parse(call![1].body)).toEqual({ parent_id: 't2' })
    expect(document.body.querySelector('[data-help-move-list]')).toBeNull()
    expect(host.querySelector('[data-help-notice]')?.textContent).toContain('Moved to Slack')
    await unmount()
  })

  it('Move to another section, for a topic, lists the sections only', async () => {
    const f = stubFetch({ '/api/help/entries': TWO_SECTIONS })
    const { host, unmount } = await mount(<HelpScreen canEdit role="super_admin" />)
    await click(host.querySelector('[data-help-section="s1"]'))
    await click(host.querySelector('[aria-label="More for Connect Jobber"]'))
    await click(menuItem('Move to another section…'))
    expect(Array.from(document.body.querySelectorAll('[data-help-dest]')).map(b => b.getAttribute('data-help-dest'))).toEqual(['s1', 's2'])
    await click(document.body.querySelector('[data-help-dest="s2"]'))
    await act(async () => { await Promise.resolve() })
    const call = f.mock.calls.find(c => String(c[0]).endsWith('/api/help/entries/t1/move'))
    expect(JSON.parse(call![1].body)).toEqual({ parent_id: 's2' })
    await unmount()
  })

  it('a refused move says why, in the window, and leaves it open', async () => {
    ;(globalThis as any).fetch = vi.fn(async (url: any) => String(url).endsWith('/move')
      ? ({ ok: false, status: 400, json: async () => ({ error: 'That place is deleted. Restore it first.' }) })
      : ({ ok: true, status: 200, json: async () => TWO_SECTIONS }))
    const { host, unmount } = await mount(<HelpScreen canEdit role="super_admin" />)
    await click(host.querySelector('[data-help-section="s1"]'))
    await click(host.querySelector('[aria-label="More for Turn on alerts"]'))
    await click(menuItem('Move to another topic…'))
    await click(document.body.querySelector('[data-help-dest="t2"]'))
    await act(async () => { await Promise.resolve() })
    expect(document.body.textContent).toContain('That place is deleted. Restore it first.')
    expect(document.body.querySelector('[data-help-move-list]')).toBeTruthy()
    await unmount()
  })

  it('Rename sends the new name only', async () => {
    const f = stubFetch({ '/api/help/entries': TWO_SECTIONS })
    const { host, unmount } = await mount(<HelpScreen canEdit role="super_admin" />)
    await click(host.querySelector('[data-help-section="s1"]'))
    await click(host.querySelector('[aria-label="More for Connect Jobber"]'))
    await click(menuItem('Rename'))
    const input = document.getElementById('help-rename') as HTMLInputElement
    expect(input.value).toBe('Connect Jobber')
    expect(input.style.fontSize).toBe('16px')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Jobber')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(bodyButton('Save'))
    await act(async () => { await Promise.resolve() })
    const call = f.mock.calls.find(c => String(c[0]).endsWith('/api/help/entries/t1') && c[1]?.method === 'PATCH')
    expect(JSON.parse(call![1].body)).toEqual({ title: 'Jobber' })
    await unmount()
  })

  it('Delete asks first, then soft-deletes', async () => {
    const f = stubFetch({ '/api/help/entries': TWO_SECTIONS })
    const { host, unmount } = await mount(<HelpScreen canEdit role="super_admin" />)
    await click(host.querySelector('[aria-label="More for Getting started"]'))
    await click(menuItem('Delete'))
    expect(f.mock.calls.some(c => c[1]?.method === 'DELETE')).toBe(false)
    expect(document.body.textContent).toContain('Its topics and items go with it, and restoring the section brings them all back.')
    await click(Array.from(document.body.querySelectorAll('button')).filter(b => b.textContent === 'Delete').pop()!)
    await act(async () => { await Promise.resolve() })
    expect(f.mock.calls.find(c => String(c[0]).endsWith('/api/help/entries/s1') && c[1]?.method === 'DELETE')).toBeTruthy()
    await unmount()
  })

  it('Restore in Recently deleted puts the row back', async () => {
    const f = stubFetch({ '/api/help/entries': { ...TWO_SECTIONS, deleted: [{ id: 'd1', kind: 'section', title: 'Slack', deleted_at: '2026-12-15T13:27:06Z', where: '' }] } })
    const { host, unmount } = await mount(<HelpScreen canEdit role="super_admin" />)
    const box = host.querySelector('[data-help-recently-deleted]')!
    expect(box.textContent).toContain('Slack')
    expect(box.textContent).toContain('Section')
    await click(Array.from(box.querySelectorAll('button')).find(b => b.textContent === 'Restore')!)
    await act(async () => { await Promise.resolve() })
    const call = f.mock.calls.find(c => String(c[0]).endsWith('/api/help/entries/d1') && c[1]?.method === 'PATCH')
    expect(JSON.parse(call![1].body)).toEqual({ restore: true })
    await unmount()
  })

  it('Recently deleted shows to an editor even when empty, and never to an owner or a manager', async () => {
    stubFetch({ '/api/help/entries': { ...TWO_SECTIONS, deleted: [] } })
    const ed = await mount(<HelpScreen canEdit role="super_admin" />)
    expect(ed.host.querySelector('[data-help-recently-deleted]')?.textContent).toContain('Nothing deleted.')
    await ed.unmount()
    for (const franchiseRole of ['owner', 'manager']) {
      stubFetch({ '/api/help/entries': OWNER_TREE })
      const m = await mount(<HelpScreen canEdit={false} role="franchise" franchiseRole={franchiseRole} />)
      expect(m.host.querySelector('[data-help-recently-deleted]'), franchiseRole).toBeNull()
      expect(m.host.querySelector('[aria-label^="More for "]'), franchiseRole).toBeNull()
      await click(m.host.querySelector('[data-help-section="s1"]'))
      expect(m.host.querySelector('[aria-label^="More for "]'), franchiseRole).toBeNull()
      await m.unmount()
    }
  })
})

// ─── the item itself ───────────────────────────────────────────────

describe('an item renders', () => {
  it('with a video — the steps and the callout under it', async () => {
    stubFetch({ '/api/help/entries': OWNER_TREE })
    const { host, unmount } = await mount(<HelpScreen canEdit={false} />)
    await click(host.querySelector('[data-help-section="s1"]'))
    await click(host.querySelector('[data-help-item-row="i1"]'))
    const v = host.querySelector('video[data-help-media="video"]') as HTMLVideoElement
    expect(v).toBeTruthy()
    expect(v.getAttribute('src')).toBe(video.media_url)
    expect(v.hasAttribute('controls')).toBe(true)
    expect(v.hasAttribute('playsinline')).toBe(true)
    expect(host.querySelector('img[data-help-media]')).toBeNull()
    // free text, exactly as typed — the editor's own numbering, no list and no numbers added
    const steps = host.querySelector('[data-help-steps]') as HTMLElement
    expect(steps.textContent).toBe('1) Open Settings\n2) Tap Notifications\n\nNote: do this once.')
    expect(steps.style.whiteSpace).toBe('pre-wrap')
    expect(host.querySelector('ol')).toBeNull()
    expect(host.textContent).toContain('Get a text the moment a lead lands.')
    expect(host.textContent).toContain('Only the assignee is told.')
    await unmount()
  })

  it('with a screenshot instead — no video element', async () => {
    stubFetch({ '/api/help/entries': OWNER_TREE })
    const { host, unmount } = await mount(<HelpScreen canEdit={false} />)
    await click(host.querySelector('[data-help-section="s1"]'))
    await click(host.querySelector('[data-help-item-row="i2"]'))
    const img = host.querySelector('img[data-help-media="image"]') as HTMLImageElement
    expect(img).toBeTruthy()
    expect(img.getAttribute('src')).toBe(shot.media_url)
    expect(host.querySelector('video')).toBeNull()
    // this item has no step-by-step: nothing is shown in its place — no empty box, no heading
    expect(host.querySelector('[data-help-steps]')).toBeNull()
    await unmount()
  })
})

// ─── the ask strip ─────────────────────────────────────────────────

describe('the ask strip', () => {
  it('has three doors, and carries the topic through — type, breadcrumb, entry id — at every level', async () => {
    stubFetch({ '/api/help/entries': OWNER_TREE })
    const onAsk = vi.fn()
    const { host, unmount } = await mount(<HelpScreen canEdit={false} onAsk={onAsk} />)
    // section list: nothing chosen yet
    expect(host.querySelectorAll('[data-help-ask-strip]').length).toBe(1)
    expect(Array.from(host.querySelectorAll('[data-help-door]')).map(b => b.getAttribute('data-help-door'))).toEqual(['bug', 'question', 'feature'])
    await click(Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Ask a question')) || null)
    expect(onAsk).toHaveBeenLastCalledWith({ type: 'question', about: 'Help', context: { origin: 'help_ask_strip', screen: 'Help' } })

    await click(host.querySelector('[data-help-section="s1"]'))
    await click(Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Share an idea')) || null)
    expect(onAsk).toHaveBeenLastCalledWith({ type: 'feature', about: 'Getting started', context: { origin: 'help_ask_strip', screen: 'Help', help_entry_id: 's1' } })

    await click(host.querySelector('[data-help-item-row="i1"]'))
    expect(host.textContent).toContain('Can’t find it in Getting started › Connect Jobber › Turn on alerts?')
    await click(Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Ask a question')) || null)
    expect(onAsk).toHaveBeenLastCalledWith({ type: 'question', about: 'Getting started › Connect Jobber › Turn on alerts', context: { origin: 'help_ask_strip', screen: 'Help', help_entry_id: 'i1' } })
    // the third door
    await click(host.querySelector('[data-help-door="bug"]'))
    expect(onAsk).toHaveBeenLastCalledWith({ type: 'bug', about: 'Getting started › Connect Jobber › Turn on alerts', context: { origin: 'help_ask_strip', screen: 'Help', help_entry_id: 'i1' } })
    await unmount()
  })
})

describe('the ask strip opens every level instead of ending it', () => {
  it('sits above the section list, the topic list and the article', async () => {
    stubFetch({ '/api/help/entries': OWNER_TREE })
    const { host, unmount } = await mount(<HelpScreen canEdit={false} onAsk={() => {}} />)
    const before = (a: Element | null, b: Element | null) => {
      expect(a).toBeTruthy(); expect(b).toBeTruthy()
      return !!(a!.compareDocumentPosition(b!) & Node.DOCUMENT_POSITION_FOLLOWING)
    }
    expect(before(host.querySelector('[data-help-ask-strip]'), host.querySelector('[data-help-section="s1"]'))).toBe(true)
    await click(host.querySelector('[data-help-section="s1"]'))
    expect(before(host.querySelector('[data-help-ask-strip]'), host.querySelector('[data-help-item-row="i1"]'))).toBe(true)
    await click(host.querySelector('[data-help-item-row="i1"]'))
    expect(before(host.querySelector('[data-help-ask-strip]'), host.querySelector('[data-help-item="i1"]'))).toBe(true)
    await unmount()
  })
})

// ─── My requests ───────────────────────────────────────────────────

const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString()
const feedbackItem = {
  id: 'fb1', title: 'Alerts stopped', description: 'No texts since Tuesday.', type: 'bug', status: 'under_review',
  user_id: 'u1', submitter_name: 'Ankur Patel', location_id: 'loc-1', created_at: daysAgo(4), updated_at: daysAgo(4),
  admin_response: 'Found it — a fix is queued.', admin_response_at: daysAgo(1), reply_seen_at: null, attachments: [], is_internal: false,
  replies: [{ id: 'r1', author_id: 'admin-1', author_role: 'team', body: 'Found it — a fix is queued.', created_at: daysAgo(1) }],
}

describe('My requests', () => {
  it('for an owner is the owner screen — same route, same items, same thread, no second heading', async () => {
    const f = stubFetch({ '/api/help/entries': OWNER_TREE, '/api/admin/feedback': { items: [feedbackItem] }, '/api/feedback/seen': { marked: 1, supported: true } })
    const { host, unmount } = await mount(asUser('u1', <HelpScreen canEdit={false} role="franchise" franchiseRole="owner" />))
    await click(Array.from(host.querySelectorAll('[role="tab"]')).find(b => b.textContent === 'My requests') || null)
    await act(async () => { await Promise.resolve() })
    expect(host.textContent).not.toContain('What you’ve told us')
    expect(host.querySelector('h1')?.textContent).toBe('Help')
    expect(host.textContent).toContain('Alerts stopped')
    expect(host.textContent).toContain('The team replied')
    expect(host.textContent).toContain('Found it — a fix is queued.')
    expect(host.textContent).toContain('Write back')
    expect(f.mock.calls.some(c => String(c[0]).startsWith('/api/admin/feedback'))).toBe(true)
    await unmount()
  })

  it('for a corporate user is their own list from /api/feedback, the composer\'s My Items', async () => {
    const f = stubFetch({ '/api/help/entries': EDITOR_TREE, '/api/feedback': { items: [feedbackItem] } })
    const { host, unmount } = await mount(asUser('u1', <HelpScreen canEdit role="corporate" franchiseRole="owner" initialTab="requests" />))
    await act(async () => { await Promise.resolve() })
    expect(host.textContent).toContain('Alerts stopped')
    expect(host.textContent).toContain('Found it — a fix is queued.')
    expect(f.mock.calls.some(c => String(c[0]) === '/api/feedback')).toBe(true)
    expect(f.mock.calls.some(c => String(c[0]).startsWith('/api/admin/feedback'))).toBe(false)
    await unmount()
  })

  it('?tab=requests lands on My requests', async () => {
    window.history.replaceState({}, '', '/help?tab=requests')
    stubFetch({ '/api/help/entries': OWNER_TREE, '/api/admin/feedback': { items: [] }, '/api/feedback/seen': { marked: 0, supported: true } })
    const { host, unmount } = await mount(asUser('u1', <HelpScreen canEdit={false} role="franchise" franchiseRole="manager" />))
    await act(async () => { await Promise.resolve() })
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('My requests')
    await unmount()
  })
})

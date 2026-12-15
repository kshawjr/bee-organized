// components/help/HelpScreen.jsx
// ─────────────────────────────────────────────────────────────
// The Help section. Three tabs:
//
//   Help         sections › topics › items, drilled one level at a time so a
//                phone screen only ever shows one list. An item is a title, a
//                one-line lead, EITHER a video OR a screenshot, the step-by-step
//                as free text, and one optional callout for the thing people get
//                wrong. Every level OPENS with the ask strip (it used to end
//                each level, after the whole article list).
//
//   My requests  the owner's own feedback items and reply threads: the
//                owner/manager screen (OwnerFeedbackScreen) for franchise
//                owners and managers, and a plain list of the viewer's own
//                items for everyone else. Both render the ONE card
//                (components/feedback/FeedbackCard) — same design, same
//                unread marker; view-as only hides the actions.
//
//   What's new   the weekly release note (components/help/WhatsNew): the
//                published weeks, newest first, grouped New / Changed /
//                Fixed; for editors the open draft above them, editable
//                inline, with the Slack preview + post. ?tab=new lands here.
//
// AUTHORING is the plus buttons, one ··· menu per row, and the pencil on an
// item's own page — all of it renders only when `canEdit` is true
// (super_admin / corporate, and never under view-as).
// The server is the real gate: an owner's GET never contains a draft and
// every write route 403s them — see lib/beta-help-routes.test.ts.
//
// THE ROW MENU (FL-420, components/help/HelpRowActions): Move up, Move down,
// Move to another topic/section (not on sections), Rename, Delete. DELETE is
// soft — the row is stamped, disappears with everything under it, and sits
// in "Recently deleted" at the bottom of the Help list for editors, with
// Restore. The item page's pencil still opens the full edit form.
//
// NOTHING IN THIS FILE IS NAMED `top`. It is a browser global (window.top)
// and shadowing it throws before the page runs — it bit the mockup.
// ─────────────────────────────────────────────────────────────
'use client'

import React, { useState, useEffect, useCallback, useMemo, useRef, useContext } from 'react'
import { T } from '@/components/hive/shared/tokens'
import BeeLoader from '@/components/hive/shared/BeeLoader'
import useIsMobile from '@/components/hive/shared/useIsMobile'
import { IconPlus, IconPencil, IconChevronRight } from '@/components/ui/icons'
import { HelpRowMenu, MoveToSheet, RenameSheet, DeleteSheet, RecentlyDeleted } from '@/components/help/HelpRowActions'
import { CurrentUserContext } from '@/components/hive/shared/currentUserContext'
import OwnerFeedbackScreen from '@/components/feedback/OwnerFeedbackScreen'
import FeedbackCard, { isUnreadReply, seenSupported, useFeedbackCardHandlers } from '@/components/feedback/FeedbackCard'
import { AskStrip } from '@/components/help/AskStrip'
import HelpEntryForm from '@/components/help/HelpEntryForm'
import WhatsNew from '@/components/help/WhatsNew'
import { helpBreadcrumb, stepsText } from '@/lib/help-content'

const FONT = '"DM Sans",system-ui,sans-serif'

// ── small shared pieces ───────────────────────────────────────

function DraftChip() {
  return (
    <span style={{ fontSize: '11px', fontWeight: 600, padding: '2px 8px', borderRadius: T.radius.pill, background: T.family.amber.bg, color: T.family.amber.text, whiteSpace: 'nowrap' }}>
      Draft
    </span>
  )
}

// A 44px square tap target around a small glyph — the editor controls.
const iconBtn = {
  width: '44px', height: '44px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  background: 'transparent', border: 'none', color: T.ink.muted, cursor: 'pointer', padding: 0, borderRadius: T.radius.control,
}

// The dashed "+ Add …" row at the bottom of a list. Editors only.
function AddButton({ label, onClick }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} data-help-add={label}
      style={{ width: '100%', minHeight: '48px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', background: 'transparent', border: T.border.dashed, borderRadius: T.radius.inset, color: T.ink.secondary, fontFamily: 'inherit', fontWeight: 600, cursor: 'pointer' }}>
      <IconPlus size={14} /> {label}
    </button>
  )
}

function BackLink({ label, onClick }) {
  return (
    <button type="button" onClick={onClick} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', minHeight: '44px', padding: '0 6px 0 0', background: 'transparent', border: 'none', color: T.accent.fg, fontFamily: 'inherit', fontWeight: 600, cursor: 'pointer' }}>
      <span style={{ display: 'inline-block', transform: 'rotate(180deg)' }}><IconChevronRight size={14} /></span> {label}
    </button>
  )
}

// The three doors live in components/help/AskStrip; re-exported for the
// callers that have always imported them from here.
export { AskStrip }

// ── one item, in full ─────────────────────────────────────────
export function HelpItemView({ item }) {
  return (
    <article data-help-item={item.id}>
      <h2 style={{ fontFamily: 'Georgia,serif', fontSize: '22px', fontWeight: 600, color: T.ink.primary, margin: '0 0 4px', lineHeight: 1.25, display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
        {item.title}{item.status === 'draft' && <DraftChip />}
      </h2>
      {item.lead && <p style={{ fontSize: '15px', color: T.ink.secondary, margin: '0 0 14px', lineHeight: 1.5 }}>{item.lead}</p>}
      {item.media_kind === 'video' && item.media_url && (
        <video src={item.media_url} controls playsInline preload="metadata" data-help-media="video"
          style={{ width: '100%', borderRadius: T.radius.inset, background: '#000', marginBottom: '14px', display: 'block' }} />
      )}
      {item.media_kind === 'image' && item.media_url && (
        <img src={item.media_url} alt={item.title} data-help-media="image"
          style={{ width: '100%', borderRadius: T.radius.inset, border: T.border.thin, marginBottom: '14px', display: 'block' }} />
      )}
      {/* The step-by-step is free text, shown exactly as the editor typed it:
          their own numbering, their line breaks, their blank lines. No list,
          no numbers added. An item with none shows nothing here at all. */}
      {stepsText(item.steps) && (
        <div data-help-steps style={{ margin: '0 0 14px', fontSize: '15px', color: T.ink.primary, lineHeight: 1.6, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {stepsText(item.steps)}
        </div>
      )}
      {item.callout && (
        <div style={{ background: T.brand.goldSoft, borderLeft: `3px solid ${T.brand.gold}`, borderRadius: '0 8px 8px 0', padding: '11px 14px' }}>
          <p style={{ margin: 0, fontSize: '14px', color: T.ink.primary, lineHeight: 1.5 }}><b>Watch out:</b> {item.callout}</p>
        </div>
      )}
    </article>
  )
}

// ── My requests, for the roles that have no owner screen ──────
// Lite users and the corp tier: their own items, newest first as the route
// returns them, on the same card the owner screen uses — with its unread
// marker, which these roles never had. Under view-as the cards are read-only:
// they are someone else's reports, and the server would refuse every write.
function MyRequestsList({ viewAsUserId }) {
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const myId = useContext(CurrentUserContext)?.id || null
  const { markSeen, appendReply, applyEdit, applyDelete } = useFeedbackCardHandlers(setItems)
  const load = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const res = await fetch(viewAsUserId ? `/api/feedback?user_id=${encodeURIComponent(viewAsUserId)}` : '/api/feedback')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      setItems(Array.isArray(data.items) ? data.items : [])
    } catch { setError("Couldn't load your items. Please try again.") }
    finally { setLoading(false) }
  }, [viewAsUserId])
  useEffect(() => { load() }, [load])
  const supported = seenSupported(items)
  if (loading) return <BeeLoader label="Gathering your reports…" />
  if (error) return <p style={{ color: T.state.danger.strong }}>{error}</p>
  if (items.length === 0) return <p style={{ color: T.ink.quiet, fontSize: '14.5px' }}>You haven&rsquo;t sent anything yet. The three doors at the top of Help are the fastest way.</p>
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      {items.map(it => (
        <FeedbackCard key={it.id} item={it} myId={myId} readOnly={!!viewAsUserId}
          isNew={supported && isUnreadReply(it, myId)}
          onSeen={markSeen} onReplied={appendReply} onEdited={applyEdit} onDeleted={applyDelete} />
      ))}
    </div>
  )
}

// ── the screen ────────────────────────────────────────────────
export default function HelpScreen({
  canEdit = false,
  // Which My requests to mount — the same split the nav makes today.
  role = 'franchise',
  franchiseRole = 'owner',
  locationId = null,
  viewAsUserId = null,
  onAsk = null,             // ({ type, description, context }) → opens the composer
  onReportSomething = null, // the owner screen's own button
  initialTab = null,        // 'help' | 'requests' | 'new' — else read from ?tab=
  // A one-shot instruction from the shell while this screen may already be
  // mounted: 'requests' (the legacy /?feedback=1 deep link) or 'ask' (the
  // Ask Bee Hub footer — land on the ask strip). Consumed once.
  intent = null,
  onIntentConsumed = null,
}) {
  const isMobile = useIsMobile()
  const [tab, setTab] = useState(() => {
    if (initialTab) return initialTab
    try {
      const t = new URLSearchParams(window.location.search).get('tab')
      return t === 'requests' ? 'requests' : t === 'new' ? 'new' : 'help'
    } catch { return 'help' }
  })
  const [sections, setSections] = useState([])
  const [deleted, setDeleted] = useState([])
  const [notSetUp, setNotSetUp] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [view, setView] = useState({ sectionId: null, topicId: null, itemId: null })
  const [form, setForm] = useState(null) // { mode, kind, parentId, entry, breadcrumb }
  const [busy, setBusy] = useState(false)
  const [sheet, setSheet] = useState(null) // { type: 'moveto' | 'rename' | 'delete', entry }
  const [notice, setNotice] = useState(null)
  const askStripRef = useRef(null)

  useEffect(() => {
    if (!intent) return
    if (intent === 'requests') setTab('requests')
    if (intent === 'ask') {
      setTab('help')
      setView({ sectionId: null, topicId: null, itemId: null })
      // After the list has rendered, bring the strip up under their thumb.
      setTimeout(() => { try { askStripRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }) } catch {} }, 60)
    }
    onIntentConsumed?.()
  }, [intent, onIntentConsumed])

  const load = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const res = await fetch('/api/help/entries')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      setSections(Array.isArray(data.sections) ? data.sections : [])
      setDeleted(Array.isArray(data.deleted) ? data.deleted : [])
      setNotSetUp(!!data.notSetUp)
    } catch { setError('Couldn’t load Help. Please try again.') }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { load() }, [load])

  const section = useMemo(() => sections.find(s => s.id === view.sectionId) || null, [sections, view.sectionId])
  const topic = useMemo(() => section?.children.find(t => t.id === view.topicId) || null, [section, view.topicId])
  const item = useMemo(() => topic?.children.find(i => i.id === view.itemId) || null, [topic, view.itemId])
  const crumbs = [section, topic, item].filter(Boolean)

  // If the thing being viewed vanished (deleted, or a draft that got
  // unpublished under view-as), step back up rather than show a blank.
  useEffect(() => {
    if (loading) return
    if (view.itemId && !item) setView(v => ({ ...v, itemId: null }))
    else if (view.topicId && !topic) setView(v => ({ ...v, topicId: null, itemId: null }))
    else if (view.sectionId && !section) setView({ sectionId: null, topicId: null, itemId: null })
  }, [loading, view, section, topic, item])

  async function move(entry, direction) {
    if (busy) return
    setBusy(true)
    try {
      const res = await fetch(`/api/help/entries/${entry.id}/move`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ direction }) })
      if (!res.ok) throw new Error()
      await load()
    } catch { setError('Couldn’t move that. Please try again.') }
    finally { setBusy(false) }
  }

  async function restore(entry) {
    if (busy) return
    setBusy(true)
    try {
      const res = await fetch(`/api/help/entries/${entry.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ restore: true }) })
      if (!res.ok) throw new Error()
      setNotice(`${entry.title} is back`)
      await load()
    } catch { setError('Couldn’t restore that. Please try again.') }
    finally { setBusy(false) }
  }

  const rowMenu = (entry, index, count) => (
    <HelpRowMenu entry={entry} canUp={index > 0} canDown={index < count - 1}
      onUp={() => move(entry, 'up')} onDown={() => move(entry, 'down')}
      onMoveTo={() => setSheet({ type: 'moveto', entry })}
      onRename={() => setSheet({ type: 'rename', entry })}
      onDelete={() => setSheet({ type: 'delete', entry })} />
  )
  const sheetDone = async (message) => { setSheet(null); setNotice(message); await load() }

  const openAdd = (kind, parentId, breadcrumb) => setForm({ mode: 'add', kind, parentId, entry: null, breadcrumb })
  const openEdit = (entry, breadcrumb) => setForm({ mode: 'edit', kind: entry.kind, parentId: entry.parent_id, entry, breadcrumb })

  const countItems = (node) => node.kind === 'item' ? 1 : node.children.reduce((n, c) => n + countItems(c), 0)

  const rowStyle = {
    width: '100%', display: 'flex', alignItems: 'center', gap: '12px', minHeight: '56px', padding: '10px 6px 10px 16px',
    background: T.surface.raised, border: T.border.card, borderRadius: T.radius.inset, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit',
  }

  // ── the three Help views ──
  const renderSections = () => (
    <>
      <AskStrip crumbs={[]} onAsk={onAsk} stripRef={askStripRef} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
        {sections.map((s, i) => (
          <div key={s.id} style={rowStyle} role="button" tabIndex={0} onClick={() => setView({ sectionId: s.id, topicId: null, itemId: null })}
            onKeyDown={e => { if (e.key === 'Enter') setView({ sectionId: s.id, topicId: null, itemId: null }) }} data-help-section={s.id}>
            <span style={{ fontSize: '22px', lineHeight: 1, flexShrink: 0 }}>{s.icon || '📘'}</span>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: 'block', fontSize: '16px', fontWeight: 600, color: T.ink.primary }}>{s.title}</span>
              <span style={{ display: 'block', fontSize: '13px', color: T.ink.quiet }}>{countItems(s)} {countItems(s) === 1 ? 'item' : 'items'}</span>
            </span>
            {canEdit
              ? rowMenu(s, i, sections.length)
              : <span style={{ color: T.ink.quiet, paddingRight: '8px' }}><IconChevronRight size={16} /></span>}
          </div>
        ))}
        {sections.length === 0 && !canEdit && (
          <p style={{ color: T.ink.quiet, fontSize: '14.5px', margin: '8px 0' }}>Nothing here yet. Help is being written — check back soon, or ask above.</p>
        )}
        {canEdit && <AddButton label="Add section" onClick={() => openAdd('section', null, '')} />}
      </div>
      {canEdit && <RecentlyDeleted deleted={deleted} onRestore={restore} busy={busy} />}
    </>
  )

  const renderSection = () => (
    <>
      <BackLink label="Help" onClick={() => setView({ sectionId: null, topicId: null, itemId: null })} />
      <h2 style={{ fontFamily: 'Georgia,serif', fontSize: '22px', fontWeight: 600, color: T.ink.primary, margin: '4px 0 14px', display: 'flex', alignItems: 'center', gap: '8px' }}>
        <span>{section.icon || '📘'}</span> {section.title}
      </h2>
      <AskStrip crumbs={[section]} onAsk={onAsk} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
        {section.children.map((t, ti) => (
          <div key={t.id} data-help-topic={t.id}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minHeight: '44px', paddingRight: canEdit ? '7px' : 0 }}>
              <h3 style={{ flex: 1, fontSize: '13px', fontWeight: 600, letterSpacing: '0.6px', textTransform: 'uppercase', color: T.ink.muted, margin: 0 }}>{t.title}</h3>
              {canEdit && rowMenu(t, ti, section.children.length)}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {t.children.map((it, ii) => (
                <div key={it.id} style={rowStyle} role="button" tabIndex={0} data-help-item-row={it.id}
                  onClick={() => setView({ sectionId: section.id, topicId: t.id, itemId: it.id })}
                  onKeyDown={e => { if (e.key === 'Enter') setView({ sectionId: section.id, topicId: t.id, itemId: it.id }) }}>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '15.5px', fontWeight: 600, color: T.ink.primary }}>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{it.title}</span>
                      {it.status === 'draft' && <DraftChip />}
                    </span>
                    {it.lead && <span style={{ display: 'block', fontSize: '13.5px', color: T.ink.muted, lineHeight: 1.4 }}>{it.lead}</span>}
                  </span>
                  <span style={{ fontSize: '14px', flexShrink: 0 }}>{it.media_kind === 'video' ? '🎥' : it.media_kind === 'image' ? '🖼️' : ''}</span>
                  {canEdit
                    ? rowMenu(it, ii, t.children.length)
                    : <span style={{ color: T.ink.quiet, paddingRight: '8px' }}><IconChevronRight size={16} /></span>}
                </div>
              ))}
              {canEdit && <AddButton label="Add item" onClick={() => openAdd('item', t.id, helpBreadcrumb([section, t]))} />}
            </div>
          </div>
        ))}
        {canEdit && <AddButton label="Add topic" onClick={() => openAdd('topic', section.id, helpBreadcrumb([section]))} />}
      </div>
    </>
  )

  const renderItem = () => (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
        <BackLink label={section.title} onClick={() => setView(v => ({ ...v, itemId: null }))} />
        {canEdit && (
          <button type="button" onClick={() => openEdit(item, helpBreadcrumb([section, topic]))} aria-label={`Edit ${item.title}`} style={{ ...iconBtn, marginLeft: 'auto' }}><IconPencil size={16} /></button>
        )}
      </div>
      <p style={{ fontSize: '13px', color: T.ink.quiet, margin: '0 0 6px' }}>{helpBreadcrumb([section, topic])}</p>
      <AskStrip crumbs={[section, topic, item]} onAsk={onAsk} />
      <HelpItemView item={item} />
    </>
  )

  const showOwnerScreen = role === 'franchise' && ['owner', 'manager'].includes(franchiseRole)

  return (
    <div style={{ maxWidth: '760px', margin: '0 auto', padding: '22px 16px 70px', fontFamily: FONT }}>
      <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: '12px', marginBottom: '16px', flexWrap: 'wrap' }}>
        <h1 style={{ fontFamily: 'Georgia,"Iowan Old Style",serif', fontWeight: 600, fontSize: '26px', lineHeight: 1.2, color: T.ink.primary, margin: 0 }}>Help</h1>
        <div style={{ display: 'flex', gap: '7px' }} role="tablist">
          {[{ key: 'help', label: 'Help' }, { key: 'new', label: 'What’s new' }, { key: 'requests', label: 'My requests' }].map(t => {
            const on = tab === t.key
            return (
              <button key={t.key} type="button" role="tab" aria-selected={on} onClick={() => setTab(t.key)}
                style={{ minHeight: '40px', border: on ? `1px solid ${T.ink.primary}` : T.border.thin, background: on ? T.ink.primary : T.surface.raised, color: on ? T.ink.inverse : T.ink.secondary, borderRadius: T.radius.pill, padding: '7px 15px', fontFamily: 'inherit', cursor: 'pointer' }}>
                {t.label}
              </button>
            )
          })}
        </div>
      </div>

      {tab === 'new' ? (
        <WhatsNew canEdit={canEdit} isMobile={isMobile} />
      ) : tab === 'requests' ? (
        showOwnerScreen
          ? <OwnerFeedbackScreen locationId={locationId} onAsk={onAsk} onReportSomething={onReportSomething} title={null} />
          : <MyRequestsList viewAsUserId={viewAsUserId} />
      ) : loading ? (
        <BeeLoader size="screen" label="Opening Help…" />
      ) : error ? (
        <div style={{ textAlign: 'center', padding: '24px 0' }}>
          <p style={{ fontSize: '13px', color: T.state.danger.strong, marginBottom: '10px' }}>{error}</p>
          <button type="button" onClick={load} style={{ padding: '8px 16px', background: T.accent.fg, border: 'none', borderRadius: T.radius.control, fontFamily: 'inherit', fontWeight: 600, color: T.accent.onFill, cursor: 'pointer' }}>Retry</button>
        </div>
      ) : (
        <>
          {notSetUp && canEdit && (
            <p style={{ fontSize: '13.5px', color: T.state.warning.deep, background: T.state.warning.bg, padding: '10px 12px', borderRadius: T.radius.control, marginBottom: '12px' }}>
              Help isn&rsquo;t set up yet — run migrations/help_entries.sql. Owners just see an empty list until then.
            </p>
          )}
          {notice && canEdit && (
            <p role="status" data-help-notice style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '14px', color: T.ink.primary, background: T.surface.sunken, border: T.border.thin, padding: '6px 6px 6px 12px', borderRadius: T.radius.control, margin: '0 0 12px' }}>
              <span style={{ flex: 1 }}>{notice}</span>
              <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" style={{ minWidth: '36px', minHeight: '36px', border: 'none', background: 'transparent', color: T.ink.quiet, cursor: 'pointer', fontFamily: 'inherit' }}>✕</button>
            </p>
          )}
          {item ? renderItem() : section ? renderSection() : renderSections()}
        </>
      )}

      {sheet?.type === 'moveto' && <MoveToSheet isMobile={isMobile} entry={sheet.entry} sections={sections} onClose={() => setSheet(null)} onDone={sheetDone} />}
      {sheet?.type === 'rename' && <RenameSheet isMobile={isMobile} entry={sheet.entry} onClose={() => setSheet(null)} onDone={sheetDone} />}
      {sheet?.type === 'delete' && <DeleteSheet isMobile={isMobile} entry={sheet.entry} onClose={() => setSheet(null)} onDone={sheetDone} />}

      {form && (
        <HelpEntryForm
          isMobile={isMobile}
          mode={form.mode} kind={form.kind} parentId={form.parentId} entry={form.entry} breadcrumb={form.breadcrumb}
          onClose={() => setForm(null)}
          onSaved={async () => { setForm(null); await load() }}
        />
      )}
    </div>
  )
}

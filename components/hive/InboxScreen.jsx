// components/hive/InboxScreen.jsx
// ─────────────────────────────────────────────────────────────
// HIVE Phase 1 step 4 — the front-of-funnel worklist (doc §7, locked
// Inbox mockup): New (no contact yet) + Attempting (being worked), the
// people NOT yet in work-world. Send to Jobber is the one door across
// (§7) — it REUSES the app's existing SendToJobberPopup confirm flow
// (mounted by the beta branch in BeeHub scope; this screen only asks
// for it via onSendToJobber). 'Log call' posts the existing
// /api/touchpoints reach_out.
//
// Bulk selection (feedback #5): the entry is the select-all checkbox at
// the TOP-LEFT of the control row above the list (the column-header
// convention, aligned to the rows' checkbox column) — one gesture enters
// selection mode AND selects all visible selectable rows; in mode it's
// the usual tri-state all↔none toggle. Row long-press stays the
// secondary door in. Then checkboxes + Remove (N), which is mark-junk
// batched over the selection with one batch Undo.
// The Jobber-owns-deletion rule (Kevin 7/10) applies
// throughout: leads are removable ONLY pre-Jobber — any row with a
// jobberRef is excluded from selection (grayed checkbox, 'Managed in
// Jobber') and gets no junk row in its ··· menu; the API 409s
// (jobber_linked_junk_rejected) as the real enforcement.
//
// Soft row actions (the ··· overflow): Snooze / Dismiss / Mark as junk.
// All three are Inbox-scoped removals riding EXISTING write paths
// (PATCH /api/leads/:id) plus session-local Sets for optimistic
// removal — the Sets also defend against the Supabase Realtime
// refetch re-inserting the person ~1s after the PATCH. Deliberate
// asymmetry: junk stops active drips (drip-lifecycle's is_junk
// branch); dismiss does NOT — dismiss = "handled in my inbox", not
// "stop nurturing", and the drip lifecycle never learns the
// inbox_dismissed_at column. deriveClientStatus is blind to all
// three, so the directory keeps reading the truth.
//
// Send gating mirrors the existing PersonPanel philosophy: hidden for
// clients already linked to Jobber (person.jobberRef — imported clients
// all carry their jobber_client_id; linked clients sync via webhooks).
// A fresh send this session flips jobberRef to 'REQ-…'/'JOB-…' (the
// popup's onDone patch) — that prefix drives the optimistic 'sent' row
// state. Rides in the beta chunk.
//
// Row anatomy (compact layout B + ghost icon actions, direction C):
// name, then ONE secondary line — status chip · tel: link. The tel:
// link DIALS (digits-only href off phone_normalized, formatted phone as
// the label); the ghost phone ICON logs a touchpoint — two different
// actions, kept distinct by tooltip + link styling. The age slot is the
// adaptive 'date · relative' (formatInboxAgeParts) — desktop puts it on
// the icons' center line in the right cluster; mobile keeps it far
// right on the secondary line.
// ─────────────────────────────────────────────────────────────
'use client'

import React, { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { deriveClientStatus, enquiryDateOf, isBackAgain } from './shared/clientStatus'
import { isSoftRemovedFromInbox } from './shared/inboxSoftRemoval'
import { DISPOSITIONS, DISPOSITION_GROUPS, confirmPrompt, CONFIRM_YES, CONFIRM_NO } from './shared/leadDispositions'
import { menuRowBox, menuLabelType, menuDescriptionType, menuHeadingType, menuConfirmPromptType } from './shared/menuType'
import { describeDismissal, dismissalLine, DISMISS_BUTTON_LABEL } from './shared/dismissalFacts'
import { isInboxCountable } from './shared/inboxCountable'
import { CHIP_STYLES, CLOSED_WON, isTerminal } from './shared/stageConfig'
import { formatInboxAgeParts } from './shared/engagementStatus'
import StatusChip from '@/components/ui/StatusChip'
import { TEXT_MUTED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/components/ui/tokens'
import { T } from './shared/tokens'
import { IconSparkles, IconPhoneOutgoing, IconPhone, IconSend, IconCheck, IconClock, IconDots, IconMapPin, IconUsers, IconMail, IconChevronRight } from '@/components/ui/icons'
import InitialsAvatar from './shared/InitialsAvatar'
import MiniAvatar from './shared/MiniAvatar'
import TouchpointModal, { METHODS } from './TouchpointModal'
import TransferLeadModal from './TransferLeadModal'
import { pageOfQueue } from '@/lib/transfer-queue-page'
import { transferErrorCopy } from '@/lib/lead-transfer-rule'
import NoCoverageModal from './NoCoverageModal'
import NetworkConvertSheet from './NetworkConvertSheet'
import CloseLostWizard from './shared/CloseLostWizard'
import { FilterButton, FilterPopover, FilterSection, CheckRow, TogglePills, SortRows, FilteredEmpty, ClearAllButton } from './shared/FilterPopover'
import { useStoredState } from './shared/useStoredControls'
import { useClickAway } from '@/components/ui/useClickAway'
import TagFilterSection from './shared/TagFilterSection'
import TagFilterChips from './shared/TagFilterChips'
import { matchesTags, matchesTagSearch } from './shared/tagFilter'
import useIsMobile from './shared/useIsMobile'
import { telHref, displayPhone } from '@/lib/phone'

const INBOX_SORTS = [
  { key: 'newest', label: 'Newest first' },
  { key: 'oldest', label: 'Oldest first' },
  { key: 'last_touch', label: 'Last touch' },
  { key: 'name', label: 'Name A–Z' },
]
// tagIds (2026-10-16): the shared tag filter, any-of, each picked tag counts
// once — the same as Network and Everyone. Saved filter sets from before carry
// no tagIds; every read goes through `|| []`.
const INBOX_FILTER_DEFAULTS = { sources: [], hasPhone: false, hasEmail: false, touchBand: null, age: null, tagIds: [] }
const inboxFilterCount = (f) =>
  (f.sources.length ? 1 : 0) + (f.hasPhone ? 1 : 0) + (f.hasEmail ? 1 : 0) + (f.touchBand ? 1 : 0) + (f.age ? 1 : 0) + (f.tagIds || []).length

// Persistent strip that reconciles the Inbox nav badge with the list: when a
// view filter is holding New/Attempting leads off the list, `count` is exactly
// how many (badge − visible), so the badge and this number agree. Shows even
// when the transfer section is on screen — the gap FilteredEmpty (all-empty
// only) misses. Plain sentence for a 45-65 audience, quiet sunken banner, and
// the SAME "Clear all" affordance as the popover so the reset reads familiar.
function HiddenByFiltersStrip({ count, onClear, searching = false, filtering = true }) {
  // The search box narrows the same lists as the filters, so it is named
  // when it is part of why leads are off the list.
  const why = searching && filtering ? 'your search and filters' : searching ? 'your search' : 'your filters'
  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap',
      padding: '7px 12px', marginBottom: '12px',
      background: T.surface.sunken, border: T.border.thin, borderRadius: T.radius.inset,
    }}>
      <span style={{ fontSize: '12px', color: T.ink.secondary, lineHeight: 1.4 }}>
        {count === 1 ? `1 lead is hidden by ${why}.` : `${count} leads are hidden by ${why}.`}
      </span>
      <ClearAllButton onClick={onClear} />
    </div>
  )
}

// Section color families ride the CHIP_STYLES pairs (teal = New, blue =
// Attempting) — the same one pair the chips and unread badge resolve to.
const TEAL = CHIP_STYLES.teal, BLUE = CHIP_STYLES.blue, AMBER = CHIP_STYLES.amber

const freshlySent = (p) => /^(REQ|JOB)-/.test(p.jobberRef || '')

// Stable empty set for the settledSendIds default — a fresh new Set() per
// render would defeat the prop's referential stability for no reason.
const EMPTY_SET = new Set()

// How long a Realtime arrival stays "fresh" enough to ring. Comfortably longer
// than the 1.5s animation (so a row that paints a beat after the merge still
// gets its full pulse) and far shorter than a session (so a remount minutes
// later is calm). The CSS owns the animation's own duration; this only decides
// whether the class goes on at all.
const REALTIME_PULSE_MS = 6000

// The after-Send waiting state (issue 155), shown in place of the row's action
// cluster once a lead has been sent to Jobber. A card can't leave the Inbox
// until its engagement exists, and the Jobber webhook founds that ~11s later
// (p90 22s) — HiveShell polls for it and injects it the moment it lands, at
// which point the row derives Active and leaves on its own. Until then this
// tells the owner the work is done and in motion, never that anything is
// waiting on THEM:
//   · setting-up — we're actively watching for it (soft clock).
//   · settled    — the poll reached its cap before the engagement landed (the
//     rare slow tail); a calm, positive close. NEVER an error — the send
//     genuinely succeeded, the record exists in Jobber, and the next page load
//     shows it. Plainspoken for a non-technical, 45-65 audience: "we're on it,"
//     not a description of the machinery.
function SentWaiting({ settled }) {
  return (
    <span style={{
      fontSize: '12px', color: T.accent.fg, fontWeight: 500, whiteSpace: 'nowrap',
      display: 'inline-flex', alignItems: 'center', gap: '5px',
    }}>
      {settled
        ? <><IconCheck size={13} /> Sent to Jobber · it’ll appear on the board shortly</>
        : <><IconClock size={13} /> Sent to Jobber · setting up…</>}
    </span>
  )
}

// ── The routing suggestion on a Needs-transfer row (20 Oct 2026) ──
// The SAME suggestion Other's Slack card shows, read through the same
// lib/route-suggestion suggestRoutesForLeads (GET /api/route-suggestions), so
// the row and the card can never disagree: up to three hives with their miles,
// the highlighted one filled, a claimed zip named outright, and "Another
// location…" for anywhere else. It replaced the row's old separate zip hint
// (lib/transfer-queue zipHintFor) — two answers on one row was the bug.
//
// ONE PRESS ROUTES — after a 5-second "Moving to Lincoln… Undo" (Kevin): a
// transfer emails an owner and starts a drip and can't be cleanly undone, and
// a stray click on a list of ten is far likelier than on a Slack card. The
// move fires only when the 5 seconds run out; Undo, or leaving the Inbox
// before then, cancels it and nothing is sent.
export const ROUTE_UNDO_MS = 5000

// A chip's words: the card's own label ("Lincoln · 19 mi"), or for a claimed
// zip the hive named outright.
export const routeChipLabel = (kind, option) =>
  kind === 'claimed' ? `${option.name} · their zip` : option.label

// Origin line for a Needs-transfer row: "city, ST zip → Location · project ·
// from global form". Each part drops out when absent (a lead may carry a zip
// but no street, or no project_type yet).
const transferOriginLine = (p) => {
  const cityState = [p.originCity, p.originState].filter(Boolean).join(', ')
  const place = [cityState, p.originZip].filter(Boolean).join(' ')
  return [place, p.project, 'from global form'].filter(Boolean).join(' · ')
}

// ONE heading treatment for all three bands. `onToggle` makes it a disclosure
// (Dismissed); without it the markup is byte-identical to what New and
// Attempting have always rendered.
//
// A div role="button", NOT a <button> — the same choice ClientGroupedList's
// band headers make, and for the same reason: globals.css has
// `button{font-size:16px!important}` as an iOS zoom guard, and .bee-small-action
// releases it only as far as 12px. Either way a real button would render this
// heading larger than the two beside it, which is exactly the "same heading
// treatment" this is supposed to be. Keyboard support is wired by hand because
// a div does not come with it.
function SectionLabel({ glyph, color, label, count, hint, expanded = null, onToggle = null }) {
  const inner = (
    <>
      <span style={{ marginRight: '5px' }}>{glyph}</span>
      {label} · {count} · <span style={{ color, opacity: 0.55, textTransform: 'none', letterSpacing: '0.3px' }}>{hint}</span>
    </>
  )
  const type = { fontSize: '11px', fontWeight: 500, letterSpacing: '0.6px', textTransform: 'uppercase', color }
  if (!onToggle) return <p style={{ ...type, marginBottom: '8px' }}>{inner}</p>
  return (
    <div
      role="button"
      tabIndex={0}
      aria-expanded={!!expanded}
      aria-label={`${label} group`}
      onClick={onToggle}
      onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onToggle() } }}
      style={{ ...type, marginBottom: '8px', display: 'flex', alignItems: 'center', cursor: 'pointer' }}>
      <span>{inner}</span>
      <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', color }}>
        <IconChevronRight size={14} style={{ transform: expanded ? 'rotate(90deg)' : 'none', transition: 'transform 0.15s' }} />
      </span>
    </div>
  )
}

// Ghost icon actions (direction C): borderless, no pill background —
// a muted 17px glyph in a 32px tap target that darkens on hover (the
// .bee-ghost-btn rule). Icon-only, so every trigger carries aria-label
// + title; the ··· overflow CONTENTS are unchanged from the soft-actions
// commit — this restyles only the visible triggers.
const ghostBtn = {
  width: '32px', height: '32px', padding: 0,
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  border: 'none', background: 'transparent', borderRadius: T.radius.control,
  color: `var(--text-muted, ${TEXT_MUTED})`,
  cursor: 'pointer', fontFamily: 'inherit',
}

function GhostIconButton({ label, icon: Icon, disabled, onClick, ...rest }) {
  return (
    <button className="bee-ghost-btn" aria-label={label} title={label}
      disabled={disabled} style={ghostBtn} onClick={onClick} {...rest}>
      <Icon size={17} />
    </button>
  )
}

// The SECOND disposition beside Route: "nobody covers them". An OUTLINE sand
// control rather than a second filled pill — two filled corporate pills side by
// side would read as equal-weight primaries and make the row a fork with no
// default. Route is the expected outcome (assign an owner); No coverage is the
// deliberate exception (we can't). Same sand family so it still reads as a
// corporate disposition, not a location action. The click opens NoCoverageModal
// against /api/leads/:id/no-coverage.
function NoCoveragePill({ disabled, onClick }) {
  return (
    <button className="bee-no-coverage-pill bee-chip-action" aria-label="No coverage" title="Not available in their area — email + mailing-list invite"
      disabled={disabled} onClick={onClick}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: '5px',
        padding: '7px 13px', borderRadius: T.radius.pill,
        border: `1px solid ${T.corp.border}`, background: 'transparent', color: T.corp.fg,
        // .bee-chip-action releases the 16px button floor (globals.css) to
        // 13.5px, matching the hive chips beside it on the same line.
        fontSize: '13.5px', fontWeight: 600, lineHeight: 1, whiteSpace: 'nowrap',
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.5 : 1,
      }}>
      <IconMail size={13} />
      No coverage
    </button>
  )
}

// The row's age slot — adaptive 'date · relative' (formatInboxAgeParts:
// relative-only under 24h, 'Jun 5 · 29d ago' inside a month, date-only
// past it, year added for prior years). Anchor in --text-secondary,
// the '· hint' in --text-muted; ONE nowrap line that truncates
// tail-first, so the hint drops before the date ever does.
// The date an Inbox row's age is shown from: the ENQUIRY date — the lead's
// created date, or the latest website resubmission when later (a returning
// client's lead row may be years old; what is new is the form they just
// filled in). Sort uses the same anchor, so "oldest first" is oldest enquiry.
function inboxAgeAnchor(p) {
  return enquiryDateOf(p) || p.created
}

// "Worked with you Apr 2025" — month + year of the last Closed Won engagement,
// the one history line a "Back again" row shows when the form carried no
// request details. Nothing else on that line (no value, no project type).
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
function workedWithYouLine(p) {
  const iso = p.wonEngagements?.lastClosedAt
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `Worked with you ${MONTHS_SHORT[d.getMonth()]} ${d.getFullYear()}`
}

function AgeInline({ created, nowMs, style = {} }) {
  const { anchor, hint } = formatInboxAgeParts(created, nowMs)
  return (
    <span className="bee-inbox-age" style={{
      fontSize: '11px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
      color: `var(--text-secondary, ${TEXT_SECONDARY})`, ...style,
    }}>
      {anchor}
      {hint && <span style={{ color: `var(--text-muted, ${TEXT_MUTED})` }}> · {hint}</span>}
    </span>
  )
}

// One row of the ··· overflow menu. stopPropagation keeps the click off
// the row (which opens the ClientProfile) and off the document
// outside-click closer.
function MenuRow({ label, description, danger, disabled, onPick, testid }) {
  // Type comes from shared/menuType so this row and the client card's cannot
  // drift. The label is the choice and carries the weight AND the danger
  // colour; the description is support and is always neutral. Nothing sets a
  // fontSize on the <button> — the globals.css 16px floor would discard it.
  return (
    <button disabled={disabled} data-testid={testid}
      onClick={(ev) => { ev.stopPropagation(); onPick() }}
      onMouseEnter={(ev) => { ev.currentTarget.style.background = T.surface.hover }}
      onMouseLeave={(ev) => { ev.currentTarget.style.background = 'transparent' }}
      style={menuRowBox}>
      <span data-menu-label style={menuLabelType(danger)}>{label}</span>
      {description && (
        <span data-menu-description style={menuDescriptionType}>{description}</span>
      )}
    </button>
  )
}

// The section heading above each group. Not a button — it is a label, so it
// is not focusable and not clickable.
function MenuGroupHeading({ children }) {
  return <p data-menu-heading style={{ ...menuHeadingType, whiteSpace: 'nowrap' }}>{children}</p>
}

// The in-menu confirmation. This is the pattern the junk door ALREADY used
// here (an armed danger step rendered in place of the row) — extended to
// carry the same sentence the menu row showed, rather than a new dialog.
// Deliberately not window.confirm(): a native dialog says "localhost says"
// and cannot name the lead or point at Close.
function MenuConfirm({ prompt, yes, danger, disabled, onConfirm, onCancel, testid }) {
  return (
    <div data-testid={testid} style={{ padding: '4px 2px' }}>
      {/* Neutral even when destructive: the red belongs on the verb below,
          not on the sentence explaining it. */}
      <p data-menu-confirm-prompt style={menuConfirmPromptType}>{prompt}</p>
      <MenuRow danger={danger} disabled={disabled} onPick={onConfirm} label={yes} testid={`${testid}-yes`} />
      <MenuRow disabled={disabled} onPick={onCancel} label={CONFIRM_NO} testid={`${testid}-no`} />
    </div>
  )
}

// The open ··· menu rides a portal to <body>: cardStyle keeps
// overflow:hidden (it's what clips rows to the card radius), so an
// in-card absolute popover gets amputated at the card edge — and the
// last row's menu would be lost entirely. Fixed-position coords derive
// from the trigger's rect and re-derive on scroll/resize (capture-phase
// scroll catches scrolling ancestors too), so the menu stays glued to
// its ···; it flips ABOVE the trigger when the viewport bottom would
// clip it. Horizontal anchoring keeps the pre-portal semantics: mobile
// triggers sit left-of-center so the menu grows rightward from the
// trigger's left edge (viewport-clamped); desktop hugs the trigger's
// right edge. First paint is hidden — useLayoutEffect measures the real
// menu box and positions it before the browser shows anything.
//
// The trigger is found by data attribute on EVERY placement, never held
// as an element: Row is redefined per InboxScreen render, so React
// remounts the row DOM on every render — an element captured at click
// time is already detached (rect all zeros) by the time the open
// re-render lands.
function RowMenu({ anchorId, isMobile, onClose, children }) {
  const ref = useRef(null)
  const [pos, setPos] = useState(null)

  useLayoutEffect(() => {
    const place = () => {
      const anchor = document.querySelector(`[data-bee-menu-trigger="${anchorId}"]`)
      if (!anchor) return
      const r = anchor.getBoundingClientRect()
      const w = ref.current?.offsetWidth || 0
      const h = ref.current?.offsetHeight || 0
      const below = r.bottom + 4
      const top = h && below + h > window.innerHeight - 8 && r.top - h - 4 > 8
        ? r.top - h - 4
        : below
      const left = isMobile
        ? Math.max(8, Math.min(r.left, window.innerWidth - w - 8))
        : Math.max(8, r.right - w)
      setPos({ top, left })
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [anchorId, isMobile])

  useEffect(() => {
    const onKey = (ev) => { if (ev.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return createPortal(
    <div ref={ref} data-bee-row-menu onClick={(ev) => ev.stopPropagation()}
      style={{
        position: 'fixed', top: 0, left: 0, ...(pos || {}),
        visibility: pos ? 'visible' : 'hidden',
        minWidth: '210px', zIndex: 80, background: T.surface.raised,
        border: T.border.thin,
        borderRadius: T.radius.inset, boxShadow: T.shadow.pop,
        padding: '4px',
      }}>
      {children}
    </div>,
    document.body
  )
}

export default function InboxScreen({ people = [], transferPeople = [], locationRequired = false, onOpenLocationPicker = null, engagements = [], settledSendIds = EMPTY_SET, locFilter = 'all', locations = [], locationUsers = [], onOpenPerson = () => {}, onSendToJobber = () => {}, onCallLogged = () => {}, onLeadPatched = () => {}, onPartnerCreated = () => {}, closeLostReasons = [], setToast = () => {}, readOnly = false, initialSection = null, onInitialSectionConsumed = () => {}, tags = [] }) {
  // The selected location's NAME, for the New section's header. Half of why
  // the unrouted queue read as this location's leads is that the location's
  // own section wasn't labelled either — both just read as "the inbox". Null
  // on 'all' (and whenever the roster hasn't resolved the id), where there is
  // no location section to name; the header falls back to a bare "New".
  const locName = locFilter === 'all'
    ? null
    : ((locations || []).find(l => l.id === locFilter) || {}).name || null
  // One-shot deep-link → scroll a target section into view on mount (Home
  // "Needs attention" cards land here: 'transfer' = Needs-transfer section,
  // 'new' = New section). Sections aren't collapsible (they always render
  // when non-empty), so this is scroll-only — no expand needed. Consumed
  // once so a re-render doesn't re-scroll.
  useEffect(() => {
    if (!initialSection) return
    const id = initialSection === 'transfer' ? 'bee-inbox-sec-transfer' : initialSection === 'new' ? 'bee-inbox-sec-new' : null
    if (id && typeof window !== 'undefined' && typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        const el = document.getElementById(id)
        if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'start' })
      })
    }
    onInitialSectionConsumed()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [busyId, setBusyId] = useState(null)
  // The person whose touchpoint composer is open — the row's phone icon
  // sets it, TouchpointModal at the bottom of the tree renders it. Held
  // as the person (not just an id) so the modal's subline survives the
  // row re-deriving out of its section the moment the log lands.
  const [touchFor, setTouchFor] = useState(null)
  // The loc_other lead whose Transfer modal is open (row button OR ··· menu).
  // Held as the person so the modal's origin subline survives the row
  // re-deriving out of the section the instant the move lands.
  const [transferFor, setTransferFor] = useState(null)
  // Which ten of the routing queue are on screen (0-based). Clamped where it
  // is read, so routing the last row of the last page steps back a page.
  const [transferPage, setTransferPage] = useState(0)
  // The routing suggestion per queued lead: { status: 'loading' | 'ready' |
  // 'failed', suggestion, locations } — see ROUTE_UNDO_MS above.
  const [routeSuggest, setRouteSuggest] = useState({})
  // A chip pressed and counting down: { [leadId]: { destId, destName } }.
  const [pendingMove, setPendingMove] = useState({})
  const [moveError, setMoveError] = useState({})
  const moveTimers = useRef({})
  // Leaving the Inbox cancels any move still counting down — it never fires
  // unseen.
  useEffect(() => () => {
    for (const t of Object.values(moveTimers.current)) clearTimeout(t)
    moveTimers.current = {}
  }, [])
  const [noCoverageFor, setNoCoverageFor] = useState(null)
  // The lead whose "Add to Network" sheet is open. Held as the person for the
  // same reason as the two above: a Move re-derives the row out of its section
  // the instant it lands, and the sheet must survive its own success.
  const [convertFor, setConvertFor] = useState(null)
  // Session-local optimistic removal for a just-transferred lead: the moved
  // lead still reads atLocOther in this snapshot until the Realtime refetch
  // re-maps it, so suppress it here so it leaves the Needs-transfer section
  // immediately (mirrors junkedIds / dismissedIds).
  const [transferredIds, setTransferredIds] = useState(() => new Set())
  // Soft-removal Sets, one per action: the row leaves the worklist
  // instantly, and a Realtime re-insert of the same person can't bring it
  // back this session even if the refetched row races ahead of the PATCH
  // landing. These stay Inbox-LOCAL on purpose — they suppress a row in
  // THIS worklist and mean nothing to the other lenses. A logged call is
  // the opposite: it changes what the person IS, so it lives in HiveShell
  // (touchPatches) and re-derives everywhere. See logCall below.
  const [junkedIds, setJunkedIds] = useState(() => new Set())
  const [snoozedIds, setSnoozedIds] = useState(() => new Set())
  const [dismissedIds, setDismissedIds] = useState(() => new Set())
  // issue 204 — a lead just closed "not interested". The durable removal is
  // issue 187's settled-lost rule (engagementCount>0 → Nurturing, off the
  // worklist) once the people refetch lands; this session Set covers the
  // optimistic gap so the row leaves the instant the wizard commits. Kept
  // LOCAL (not in isSoftRemovedFromInbox) — like the badge, that shared
  // predicate reconciles on the next refetch via engagementCount.
  const [closedLostIds, setClosedLostIds] = useState(() => new Set())
  // The lead whose "Close — not interested" wizard is open. Held as the
  // person (like touchFor/transferFor) so the wizard's subline survives the
  // row re-deriving out of its section the instant the close lands.
  const [closeLostFor, setCloseLostFor] = useState(null)
  const [menuFor, setMenuFor] = useState(null) // row id whose ··· menu is open
  // Which row is awaiting which confirmation: { id, key }. Replaces the
  // junk-only confirmJunkId — Dismiss needs the same treatment, and one bit
  // of state for both keeps them arming and disarming identically.
  const [confirmFor, setConfirmFor] = useState(null)
  // Bulk selection (feedback #5) — the Inbox is the ONLY surface where
  // leads are removable (pre-Jobber; Kevin 7/10). Remove = the same
  // mark-junk write path as the ··· row action, batched. Selection is
  // session-only state; Jobber-linked rows are never selectable.
  const [selectMode, setSelectMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [confirmRemove, setConfirmRemove] = useState(false) // bulk remove confirm step (any N)
  // Default NEWEST first (Kevin, 2026-10-21, reversing the oldest-first call
  // of 2026-09-03): owners open the Inbox to see who just came in. A sort the
  // owner has picked by hand is still honoured. The Needs-transfer queue
  // below ignores this and stays oldest-first.
  const [sortRaw, setSort] = useStoredState('bee_hive_inbox_sort', { key: 'newest' })
  const inboxSort = INBOX_SORTS.some(o => o.key === sortRaw.key) ? sortRaw.key : 'newest'
  // Inbox filters are namespaced per location scope (issue 123). The `sources`
  // filter is drawn from each location's OWN leads, so under a single shared
  // key a source set at one location emptied every other location's Inbox
  // (leads there lack that source) — and the key survived logout, following the
  // user across locations. locFilter is 'all' or a location id; every scope
  // (including 'all') gets its own ':scope' namespace, so an all-locations
  // filter set never leaks into a specific location's view and vice versa.
  const filtersKey = `bee_hive_inbox_filters:${locFilter}`
  const [filters, setFilters, clearFilters] = useStoredState(filtersKey, INBOX_FILTER_DEFAULTS)
  // One-time cleanup of the pre-namespacing key (issue 123). Its single shared
  // filter set is intentionally NOT migrated to any location — adopting it into
  // whichever location loads first would re-seed the exact cross-location leak
  // this fixes — so existing filters simply reset. Drop the orphan so it can't
  // linger in localStorage.
  useEffect(() => { try { localStorage.removeItem('bee_hive_inbox_filters') } catch {} }, [])
  const [fltOpen, setFltOpen] = useState(false)
  // Search (2026-10-16) — name, email, phone or TAG name ("realtor" finds
  // leads tagged Realtor). Not persisted: a search is a moment, filters are
  // a setting. It narrows exactly what the filters narrow (passesInboxFilters).
  const [search, setSearch] = useState('')
  const q = search.trim().toLowerCase()
  const qDigits = q.replace(/\D/g, '')
  const tagById = useMemo(() => new Map(tags.map(t => [t.id, t])), [tags])
  const pickedTags = filters.tagIds || []
  const toggleTag = (id) => setFilters(f => {
    const cur = f.tagIds || []
    return { ...f, tagIds: cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id] }
  })
  const clearAll = () => { clearFilters(); setSearch('') }
  // Dismissed is a BAND now (Kevin, seen in production 2026-09-10): the chip
  // was too hidden. It sits with New and Attempting under the same heading
  // treatment, so its COUNT is on screen whether or not anyone opens it —
  // nothing is hidden — while the ROWS stay folded away, because an owner with
  // 40 dismissed leads should not get 40 rows stacked under their worklist.
  //
  // COLLAPSED BY DEFAULT via the ClientGroupedList idiom: a keyed map where
  // ABSENT means collapsed, so a first visit is folded and each later choice
  // is remembered. useStoredState is what makes that safe — its hydration
  // guard is STATE holding the key (9c85091), so the pre-hydration default can
  // no longer be written to localStorage and clobber a real stored choice.
  //
  // Deliberately NOT namespaced per location the way bee_hive_inbox_filters is
  // (issue 123). That namespacing exists because a SOURCE filter set at one
  // location emptied every other location's Inbox; a folded band has no such
  // failure mode — it hides no count and changes no data — and one remembered
  // preference across locations is what an owner would expect.
  //
  // Still a VIEW, never a removal: it is deliberately NOT folded into
  // isSoftRemovedFromInbox's four persistent exclusions — read that file's
  // header. Those feed the nav badge, and a view that touched the badge would
  // recreate #89 exactly, which is what the badge guard test pins.
  const [collapseMap, setCollapseMap] = useStoredState('bee_hive_inbox_dismissed_collapsed', {})
  const dismissedExpanded = !!collapseMap.dismissed
  const toggleDismissed = () => setCollapseMap(prev => ({ ...prev, dismissed: !prev.dismissed }))
  const nowMs = Date.now()

  const isMobile = useIsMobile()

  // Assignee roster: id → display name, for the row's avatar-stack initials.
  // The sweep ships assignees as ids (person.assignedTo); the location team
  // roster resolves the name. An id the roster doesn't cover (a cross-location
  // owner on an 'all' view) degrades to a '?' disc, still counted in the stack.
  const assigneeRoster = useMemo(() => {
    const m = new Map()
    for (const u of (locationUsers || [])) m.set(u.id, u.name || u.email || null)
    return m
  }, [locationUsers])

  // Closes on a click away (Kevin, 2026-11-19): it holds no typing and no choice waiting to be confirmed (components/ui/useClickAway.js).
  // The row ··· menu also closes by a pick, its ··· again (or another row's),
  // or Esc. NOT while it is asking "are you sure?" (confirmFor), and never the
  // Bin menu, which is nothing but that question: those close only by their
  // own Yes or No. Every row's ··· counts as inside: its own click opens, moves
  // or closes the menu, as before (closing on the press first would redraw the
  // rows under the pointer and could send the click to the row instead).
  useClickAway(
    !!menuFor && !String(menuFor).startsWith('bin-') && !confirmFor,
    () => setMenuFor(null),
    (t) => !!t.closest?.('[data-bee-row-menu],[data-bee-menu-trigger]'),
  )

  // The single mark-as-junk confirm is scoped to the open menu — any close
  // path (a pick, Escape, the ··· again, reopening another row) disarms it, so a
  // stale "confirm junk" can never fire against a row whose menu is shut.
  useEffect(() => { if (!menuFor) setConfirmFor(null) }, [menuFor])

  const scoped = useMemo(() => (
    locFilter === 'all' ? people : people.filter(p => p.locationId === locFilter)
  ), [people, locFilter])

  // Server ships open engagements only, but session closes arrive as
  // terminal rowPatches — filter them so a just-closed row doesn't keep
  // reading Active, and collect session Closed Won for the 'Client'
  // derivation (won clients are customers; they never belong in this
  // front-of-funnel worklist).
  const openClientIds = useMemo(() => new Set(
    engagements.filter(e => !isTerminal(e.stage)).map(e => e.client_id)
  ), [engagements])
  const wonClientIds = useMemo(() => new Set(
    engagements.filter(e => e.stage === CLOSED_WON).map(e => e.client_id)
  ), [engagements])

  // A call logged this session is already IN outreachTimeline (HiveShell
  // layers it on before people reaches us), so these read the timeline
  // alone — no local splice to keep in sync with the derivation.
  const reachCount = (p) => (p.outreachTimeline || []).filter(t => t.type === 'reach_out').length
  const lastReach = (p) => Math.max(0, ...(p.outreachTimeline || []).filter(t => t.type === 'reach_out').map(t => new Date(t.occurred_at || 0).getTime() || 0))

  const passesInboxFilters = (p) => {
    if (filters.sources.length && !filters.sources.includes((p.source || '').toLowerCase() || 'unknown')) return false
    if (filters.hasPhone && !(p.phone || '').trim()) return false
    if (filters.hasEmail && !(p.email || '').trim()) return false
    if (filters.touchBand) {
      const n = reachCount(p)
      if (filters.touchBand === '0' && n !== 0) return false
      if (filters.touchBand === '1-2' && !(n >= 1 && n <= 2)) return false
      if (filters.touchBand === '3+' && n < 3) return false
    }
    if (filters.age && (nowMs - (new Date(inboxAgeAnchor(p) || 0).getTime() || 0)) < filters.age * 86400000) return false
    if (pickedTags.length && !matchesTags(p, pickedTags)) return false
    if (q && !(
      (p.name || '').toLowerCase().includes(q)
      || (p.email || '').toLowerCase().includes(q)
      || (p.phone || '').toLowerCase().includes(q)
      || (qDigits.length >= 3 && (p.phone || '').replace(/\D/g, '').includes(qDigits))
      || !!matchesTagSearch(p, q, tagById)
    )) return false
    return true
  }

  const sourceOptions = useMemo(() => {
    const present = new Set()
    for (const p of scoped) present.add((p.source || '').toLowerCase() || 'unknown')
    return [...present].sort()
  }, [scoped])

  const { transfer, fresh, working } = useMemo(() => {
    const transfer = [], fresh = [], working = []
    for (const p of scoped) {
      // Soft removals — session Set OR the DB-backed field (rows arriving
      // already junked/snoozed/dismissed, incl. Realtime refetches). These
      // are Inbox-scoped ONLY: deriveClientStatus stays blind to them, so
      // the same person still reads New/Attempting in the directory. Shared
      // with the nav badge count via isSoftRemovedFromInbox so the two can't
      // drift again (#89). View filters below are a SEPARATE step — not
      // removals, and deliberately not part of the badge's count.
      if (isSoftRemovedFromInbox(p, nowMs, { junkedIds, snoozedIds, dismissedIds, transferredIds })) continue
      // issue 204 — a lead closed "not interested" this session leaves the
      // worklist immediately; the refetch's engagementCount makes it durable.
      if (closedLostIds.has(p.id)) continue
      if (!passesInboxFilters(p)) continue
      // loc_other rows are EXCLUDED from New/Attempting (a loc_other New lead
      // shows ONLY in the transfer section) but are no longer collected here —
      // `transfer` is built from the dedicated transferPeople array below.
      // On an 'all' load these rows are in BOTH arrays; dropping them here is
      // what keeps them from rendering twice.
      if (p.atLocOther) continue
      // The section IS the derivation now: a call logged this session is in
      // the timeline, so the person derives Attempting here and everywhere
      // else — no Inbox-local reassignment papering over a stale snapshot.
      const status = deriveClientStatus(p, openClientIds, nowMs, wonClientIds, { closedIds: closedLostIds })
      if (status === 'New') fresh.push(p)
      else if (status === 'Attempting') working.push(p)
    }
    // Needs transfer sits ABOVE New/Attempting: loc_other global-form leads
    // corp/admin routes to a real location. Sourced from transferPeople rather
    // than the location-scoped `scoped` array so the queue survives a location
    // switch (Fix 2 Phase 2) — before, selecting any real location silently
    // emptied it. The same soft-removal rules apply (a transferred/junked/
    // snoozed/dismissed row leaves the section immediately), and the array is
    // already role-gated upstream, so a franchise viewer gets [] and the
    // section self-gates on emptiness exactly as it did before.
    for (const p of (transferPeople || [])) {
      if (isSoftRemovedFromInbox(p, nowMs, { junkedIds, snoozedIds, dismissedIds, transferredIds })) continue
      if (!passesInboxFilters(p)) continue
      transfer.push(p)
    }
    // Row age = the enquiry date for a "Back again" row (the returning
    // client's lead row is years old; what is new is the form they just
    // filled in), the lead's created date for everyone else. Sort agrees.
    const created = (p) => new Date(inboxAgeAnchor(p) || 0).getTime() || 0
    const cmp = inboxSort === 'oldest' ? (a, b) => created(a) - created(b)
      : inboxSort === 'name' ? (a, b) => (a.name || '').localeCompare(b.name || '')
      : inboxSort === 'last_touch' ? (a, b) => lastReach(b) - lastReach(a)
      : (a, b) => created(b) - created(a)
    // The routing queue is ALWAYS oldest-first, whatever the Inbox sort says:
    // it is a line of people waiting, the longest wait is next, and a fixed
    // order keeps its pages still while they are being worked.
    transfer.sort((a, b) => created(a) - created(b) || String(a.id).localeCompare(String(b.id)))
    fresh.sort(cmp)
    working.sort(cmp)
    return { transfer, fresh, working }
  }, [scoped, transferPeople, openClientIds, wonClientIds, junkedIds, snoozedIds, dismissedIds, transferredIds, closedLostIds, filters, inboxSort, q, tagById]) // eslint-disable-line react-hooks/exhaustive-deps

  // Suggestions for the queue page on screen — fetched once per lead, in one
  // call per page.
  const visibleTransferIds = useMemo(
    () => (readOnly ? [] : pageOfQueue(transfer, transferPage).rows.map((p) => p.id)),
    [transfer, transferPage, readOnly],
  )
  useEffect(() => {
    const need = visibleTransferIds.filter((id) => !routeSuggest[id])
    if (need.length === 0) return
    setRouteSuggest((m) => ({ ...m, ...Object.fromEntries(need.map((id) => [id, { status: 'loading' }])) }))
    let live = true
    ;(async () => {
      try {
        const res = await fetch(`/api/route-suggestions?ids=${encodeURIComponent(need.join(','))}`)
        const json = await res.json().catch(() => ({}))
        if (!live) return
        if (!res.ok || !json?.suggestions) throw new Error(json?.error || `HTTP ${res.status}`)
        setRouteSuggest((m) => ({
          ...m,
          ...Object.fromEntries(need.map((id) => [id, { status: 'ready', suggestion: json.suggestions[id] ?? null, locations: json.locations || {} }])),
        }))
      } catch {
        if (live) setRouteSuggest((m) => ({ ...m, ...Object.fromEntries(need.map((id) => [id, { status: 'failed' }])) }))
      }
    })()
    return () => { live = false }
  }, [visibleTransferIds.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps

  function startMove(p, destId, destName) {
    if (!destId || pendingMove[p.id]) return
    setMoveError((m) => { const n = { ...m }; delete n[p.id]; return n })
    setPendingMove((m) => ({ ...m, [p.id]: { destId, destName } }))
    moveTimers.current[p.id] = setTimeout(() => fireMove(p, destId, destName), ROUTE_UNDO_MS)
  }

  function undoMove(p) {
    clearTimeout(moveTimers.current[p.id])
    delete moveTimers.current[p.id]
    setPendingMove((m) => { const n = { ...m }; delete n[p.id]; return n })
  }

  async function fireMove(p, destId, destName) {
    delete moveTimers.current[p.id]
    let json = {}
    let ok = false
    try {
      const res = await fetch(`/api/leads/${p.id}/transfer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ destination_location_id: destId }),
      })
      json = await res.json().catch(() => ({}))
      ok = res.ok && json?.success === true
    } catch {
      json = { error: 'network' }
    }
    setPendingMove((m) => { const n = { ...m }; delete n[p.id]; return n })
    if (ok) {
      onTransferred(p, { id: destId, name: destName }, json)
    } else {
      setMoveError((m) => ({ ...m, [p.id]: json?.error === 'network' ? 'Network error — please try again' : transferErrorCopy(json?.error) }))
    }
  }

  // How many badge-countable leads a VIEW filter is keeping off the list.
  // By construction this equals (nav badge) − (visible fresh + working): same
  // per-location scope, same isInboxCountable rule the badge uses (New/
  // Attempting AND not soft-removed, via the shared helper), same atLocOther
  // exclusion the badge already applies in practice — the ONLY difference from
  // the visible set is passesInboxFilters, so a lead lands here exactly when
  // the filter is why it isn't on the list. That makes the strip's number
  // reconcile with the badge instead of contradicting it (issue 119). Short-circuit
  // on no active filters so an unfiltered inbox never pays for the scan.
  const hiddenByFilters = useMemo(() => {
    if (inboxFilterCount(filters) === 0 && !q) return 0
    const sessionSets = { junkedIds, snoozedIds, dismissedIds, transferredIds }
    let n = 0
    for (const p of scoped) {
      if (p.atLocOther) continue
      if (passesInboxFilters(p)) continue
      if (isInboxCountable(p, openClientIds, wonClientIds, nowMs, sessionSets)) n++
    }
    return n
  }, [scoped, openClientIds, wonClientIds, junkedIds, snoozedIds, dismissedIds, transferredIds, filters, nowMs, q, tagById]) // eslint-disable-line react-hooks/exhaustive-deps

  // The Tags filter's pool: the people this Inbox could show — countable
  // New/Attempting leads plus the Dismissed band — BEFORE any view filter,
  // so the options and counts describe the Inbox, not the whole client list.
  const tagPool = useMemo(() => {
    const sessionSets = { junkedIds, snoozedIds, dismissedIds, transferredIds }
    return scoped.filter(p => !p.atLocOther && (isInboxCountable(p, openClientIds, wonClientIds, nowMs, sessionSets) || !!p.inboxDismissedAt || dismissedIds.has(p.id)))
  }, [scoped, openClientIds, wonClientIds, junkedIds, snoozedIds, dismissedIds, transferredIds, nowMs]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Dismissed (the VIEW, never a removal) ──────────────────
  // The leads inbox_dismissed_at is hiding, in the current scope. Courtney
  // Grady (Central Denver) is why this exists: dismissed by mistake, still a
  // live lead, still on the Client List, still in the drip — and invisible in
  // the one place anyone looks for work, for 36 hours.
  //
  // This list is built from `scoped` INDEPENDENTLY of the worklist derivation
  // above, and it is NOT part of any count the nav badge reads. It shares the
  // view filters with the worklist so the chip's number and its rows always
  // agree with each other and with the filter row they sit on; it does NOT
  // share the soft-removal test, because being dismissed is the entry
  // criterion here rather than a reason to drop out. A lead that is ALSO
  // junked, snoozed or transferred stays out — those are different holds with
  // their own homes (the Bin, a date, another location), and surfacing them
  // here would make "Dismissed" mean "everything hidden".
  const dismissedRows = useMemo(() => {
    const rows = []
    for (const p of scoped) {
      if (p.atLocOther) continue
      if (!p.inboxDismissedAt && !dismissedIds.has(p.id)) continue
      // Only the dismiss hold — not junk, not a live snooze, not a transfer.
      if (p.isJunk || junkedIds.has(p.id)) continue
      if (snoozedIds.has(p.id) || (p.snoozeUntil && new Date(p.snoozeUntil).getTime() > nowMs)) continue
      if (transferredIds.has(p.id)) continue
      if (!passesInboxFilters(p)) continue
      rows.push(p)
    }
    // Most recently set aside first — the mis-click someone is looking for is
    // the one that just happened.
    rows.sort((a, b) => new Date(b.inboxDismissedAt || 0).getTime() - new Date(a.inboxDismissedAt || 0).getTime())
    return rows
  }, [scoped, junkedIds, snoozedIds, dismissedIds, transferredIds, filters, nowMs, q, tagById]) // eslint-disable-line react-hooks/exhaustive-deps

  // actor id → display name, from the roster this screen ALREADY holds for the
  // assignee stack. Resolving here costs nothing — no fetch, no widened
  // select, no per-row lookup. An id the roster can't cover (a corporate admin
  // acting on a franchise's lead — 1 of 95 in prod) resolves to null, and
  // dismissalLine falls back to the bare date rather than inventing anybody.
  const resolveActorName = useMemo(() => (id) => assigneeRoster.get(id) || null, [assigneeRoster])

  // ── Selection universe ─────────────────────────────────────
  // The VISIBLE rows (filters + section derivation already applied),
  // minus Jobber-linked ones: a linked lead's lifecycle belongs to
  // Jobber (its *_DESTROY webhooks are the only deletion path), so it
  // is never selectable. jobberRef covers real links AND this session's
  // optimistic 'REQ-…'/'JOB-…' sends. Selection SURVIVES filter changes
  // but only currently-visible selectable rows count toward Remove —
  // select-all-then-narrow can never junk a hidden row.
  const visibleRows = useMemo(() => [...fresh, ...working], [fresh, working])
  const selectableIds = useMemo(() => new Set(visibleRows.filter(p => !p.jobberRef).map(p => p.id)), [visibleRows])
  const effectiveSelected = useMemo(() => [...selectedIds].filter(id => selectableIds.has(id)), [selectedIds, selectableIds])
  const selCount = effectiveSelected.length

  const exitSelect = () => { setSelectMode(false); setSelectedIds(new Set()); setConfirmRemove(false) }
  const toggleSelect = (p) => {
    if (p.jobberRef) return // managed in Jobber — never selectable
    setConfirmRemove(false)
    setSelectedIds(prev => {
      const n = new Set(prev)
      if (n.has(p.id)) n.delete(p.id); else n.add(p.id)
      return n
    })
  }
  const toggleSelectAll = () => {
    setConfirmRemove(false)
    setSelectedIds(selCount === selectableIds.size ? new Set() : new Set(selectableIds))
  }
  // The top-left header checkbox (THE entry affordance): out of selection
  // mode, one gesture enters it AND selects everything visible+selectable;
  // in mode it's the standard all↔none toggle the bulk bar button mirrors.
  const headerSelectAll = () => {
    if (readOnly) return
    if (!selectMode) {
      setSelectMode(true)
      setConfirmRemove(false)
      setSelectedIds(new Set(selectableIds))
    } else toggleSelectAll()
  }

  // Long-press on a row (mobile path into selection mode). Cancelled by
  // release/leave; touch scrolling fires pointercancel, which also
  // cancels. A fired long-press swallows the click that follows it.
  const lpTimer = useRef(null)
  const lpFired = useRef(false)
  const pressStart = (p) => {
    if (readOnly) return
    lpFired.current = false
    clearTimeout(lpTimer.current)
    lpTimer.current = setTimeout(() => {
      lpFired.current = true
      if (!selectMode) { setSelectMode(true); toggleSelect(p) }
    }, 500)
  }
  const pressEnd = () => clearTimeout(lpTimer.current)
  useEffect(() => () => clearTimeout(lpTimer.current), [])

  async function patchLead(id, patch) {
    const res = await fetch(`/api/leads/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
    if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || `HTTP ${res.status}`)
  }

  const addTo = (setter, id) => setter(prev => new Set(prev).add(id))
  const dropFrom = (setter, id) => setter(prev => { const n = new Set(prev); n.delete(id); return n })

  // InlineToast (BeeHub scope) renders {msg} verbatim, so a React node
  // rides through untouched — the Undo button lives inside the toast.
  // The undo window is the host's toast auto-dismiss (~3s by default); the
  // host honors an explicit `duration`, and every undo here passes 6s (junk,
  // bulk remove, dismiss, put back) to give a real window to catch a stray
  // click — scoped to undos, never a global toast-default change.
  const undoToast = (text, onUndo, duration) => ({
    kind: 'success',
    ...(duration ? { duration } : {}),
    msg: (
      <span>
        {text} ·{' '}
        <button onClick={onUndo}
          style={{ background: 'none', border: 'none', padding: 0, color: T.ink.inverse, font: 'inherit', textDecoration: 'underline', cursor: 'pointer' }}>
          Undo
        </button>
      </span>
    ),
  })

  async function markJunk(p) {
    setBusyId(p.id)
    try {
      // Existing soft-delete write path; server-side this trips the drip
      // lifecycle's is_junk branch (stop active drips + cancel stage
      // emails) — desired for junk, and exactly what dismiss must NOT do.
      await patchLead(p.id, { is_junk: true })
      addTo(setJunkedIds, p.id)
      setToast(undoToast('Marked as junk', async () => {
        try {
          // Clears is_junk and NOTHING else. A dismissed lead that was binned
          // comes back to the Dismissed band still dismissed — junk and
          // dismiss are separate states, and undoing one must not silently
          // clear the other. Hence the wording: "restored" would read as "back
          // in your worklist", which is not what happened.
          await patchLead(p.id, { is_junk: false })
          dropFrom(setJunkedIds, p.id)
          setToast({ kind: 'success', msg: p.inboxDismissedAt ? `${p.name} is back under Dismissed` : `${p.name} restored` })
        } catch (e) {
          setToast({ kind: 'error', msg: `Undo failed: ${e.message}` })
        }
      }, 6000))
    } catch (e) {
      setToast({ kind: 'error', msg: `Junk failed: ${e.message}` })
    } finally {
      setBusyId(null)
    }
  }

  // Bulk Remove — mark-junk semantics, batched: leaves the Inbox
  // immediately, drips stop / welcome cancels server-side (the same
  // is_junk branch the single action trips), recoverable via the Bin
  // and the batch Undo below. Hard delete stays super_admin Bin
  // territory. Partial failures keep the failed rows in place and say
  // so; Undo restores exactly the rows that were removed.
  function requestRemove() {
    if (selCount === 0) return
    // Confirm-first is the rule for every destructive bulk remove, not a
    // >5 special case (Kevin 7/11) — one deliberate confirm, then the write.
    if (!confirmRemove) { setConfirmRemove(true); return }
    bulkRemoveSelected()
  }

  async function bulkRemoveSelected() {
    const rows = visibleRows.filter(p => selectedIds.has(p.id) && !p.jobberRef)
    if (rows.length === 0) return
    setBusyId('bulk')
    try {
      const results = await Promise.allSettled(rows.map(p => patchLead(p.id, { is_junk: true })))
      const done = rows.filter((_, i) => results[i].status === 'fulfilled')
      const failed = rows.length - done.length
      exitSelect()
      if (done.length === 0) {
        setToast({ kind: 'error', msg: 'Remove failed — please try again' })
        return
      }
      setJunkedIds(prev => { const n = new Set(prev); done.forEach(p => n.add(p.id)); return n })
      const text = failed > 0
        ? `Removed ${done.length} of ${rows.length} (${failed} failed)`
        : `Removed ${done.length} ${done.length === 1 ? 'lead' : 'leads'}`
      setToast(undoToast(text, async () => {
        const undos = await Promise.allSettled(done.map(p => patchLead(p.id, { is_junk: false })))
        const restored = done.filter((_, i) => undos[i].status === 'fulfilled')
        setJunkedIds(prev => { const n = new Set(prev); restored.forEach(p => n.delete(p.id)); return n })
        if (restored.length === done.length) setToast({ kind: 'success', msg: `${restored.length} restored` })
        else setToast({ kind: 'error', msg: `Undo failed for ${done.length - restored.length} of ${done.length}` })
      }, 6000))
    } finally {
      setBusyId(null)
    }
  }

  // snoozeLead is GONE (2026-09-16) — it was the only way to SET a snooze
  // from the Inbox, and the menu items that called it are removed. Used 8
  // times in the platform's life against 157 dismissals.
  //
  // DELIBERATELY STILL HERE, because 3 leads are snoozed right now and must
  // keep behaving correctly until they wake naturally:
  //   · leads.snoozed_until — untouched
  //   · isSoftRemovedFromInbox's future-snooze test — untouched, so those 3
  //     stay off the worklist and out of the nav badge
  //   · Un-snooze on the card's Timeline (shared/Timeline.jsx) — untouched,
  //     so a snoozed lead can still be woken by hand
  //   · the snoozedIds session Set below — kept EMPTY rather than deleted, so
  //     the shared predicate's sessionSets contract is byte-identical; it
  //     costs nothing and means nothing else had to change.
  // Removing the way IN was the job. Removing the plumbing was not.

  async function dismissLead(p) {
    setBusyId(p.id)
    try {
      await patchLead(p.id, { inbox_dismissed_at: new Date().toISOString() })
      addTo(setDismissedIds, p.id)
      // Audit trail survives the row leaving the worklist — mirror the
      // resurrection log (system touchpoint, no human author). Fire-and-
      // forget like that path: the dismissal itself already landed.
      fetch('/api/touchpoints', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // actor:'session' — attribute this to whoever clicked. The route
        // resolves the id from the session; nothing identifying travels from
        // here. Without it the audit row records WHEN but never WHO, which is
        // why 84 historical dismissals can never name anybody.
        body: JSON.stringify({ lead_id: p.id, kind: 'system', method: 'system', label: DISMISS_BUTTON_LABEL, actor: 'session' }),
      }).then(r => { if (!r.ok) console.warn('Failed to log dismiss touchpoint') })
        .catch(() => console.warn('Failed to log dismiss touchpoint'))
      setToast(undoToast('Dismissed', async () => {
        try {
          await patchLead(p.id, { inbox_dismissed_at: null })
          dropFrom(setDismissedIds, p.id)
          setToast({ kind: 'success', msg: `${p.name} restored` })
        } catch (e) {
          setToast({ kind: 'error', msg: `Undo failed: ${e.message}` })
        }
      }, 6000))
    } catch (e) {
      setToast({ kind: 'error', msg: `Dismiss failed: ${e.message}` })
    } finally {
      setBusyId(null)
    }
  }

  // "Put back" — the durable undo. The toast's Undo action has always done
  // exactly this write; the only thing wrong with it was that it vanished
  // after a few seconds, which is how a mis-click became irreversible from the
  // UI. Same call, from a place that is still there tomorrow.
  //
  // No confirm step, deliberately (Kevin's call to make, made): restoring is
  // safe — it clears a hold on a lead that never stopped being live — and this
  // acts on ONE row per click, so there is no bulk gesture that could dump a
  // worklist back on somebody. A confirm on a harmless single action would be
  // the only modal in the list. The Undo toast covers the stray click.
  async function putBackLead(p) {
    setBusyId(p.id)
    try {
      await patchLead(p.id, { inbox_dismissed_at: null })
      dropFrom(setDismissedIds, p.id)
      // The row leaves the Dismissed view and re-derives into its real band
      // (New or Attempting) off inboxDismissedAt going null — no local
      // reassignment, the same discipline the rest of this screen keeps.
      onLeadPatched?.(p.id, { inbox_dismissed_at: null })
      setToast(undoToast(`${p.name} put back`, async () => {
        try {
          await patchLead(p.id, { inbox_dismissed_at: new Date().toISOString() })
          addTo(setDismissedIds, p.id)
          setToast({ kind: 'success', msg: `${p.name} dismissed again` })
        } catch (e) {
          setToast({ kind: 'error', msg: `Undo failed: ${e.message}` })
        }
      }, 6000))
    } catch (e) {
      setToast({ kind: 'error', msg: `Put back failed: ${e.message}` })
    } finally {
      setBusyId(null)
    }
  }

  // The row's phone icon OPENS the shared composer now (touchFor) rather
  // than writing a hardcoded call on one click — same modal the card and
  // the profile use, prefilled to 'call' since that's what the row's
  // affordance means. This is the submit half; `p` is the row's person
  // and the payload is the modal's.
  async function logCall(p, { method, status, notes }) {
    setBusyId(p.id)
    try {
      const res = await fetch('/api/touchpoints', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lead_id: p.id, kind: 'reach_out', label: 'Reach-out', method, ...(status ? { status } : {}), ...(notes ? { notes } : {}) }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j?.error || `HTTP ${res.status}`)
      // Hand the CONFIRMED touchpoint UP (§8.5 direction rule — the same
      // real-row discipline as onCreated, never a stub). HiveShell
      // layers it onto the people snapshot, so this row moves New →
      // Attempting instantly AND the directory chip and the badge re-derive
      // with it. The Inbox no longer keeps its own private truth.
      onCallLogged(p.id, j.touchpoint)
      setTouchFor(null)
      const what = METHODS.find(m => m.value === method)?.label || 'Touchpoint'
      setToast({ kind: 'success', msg: `${what} logged for ${p.name}` })
    } catch (e) {
      setToast({ kind: 'error', msg: `Log failed: ${e.message}` })
    } finally {
      setBusyId(null)
    }
  }

  // The transfer landed (endpoint already moved the lead + notified +
  // re-enrolled). Suppress the row this session and confirm; the Realtime
  // refetch will re-map it under its new location.
  // An `attached_to` result means the person was already a client there: the
  // enquiry went onto that record and this copy was binned, not moved.
  function onTransferred(p, dest, result) {
    addTo(setTransferredIds, p.id)
    setTransferFor(null)
    setToast({ kind: 'success', msg: result?.attached_to
      ? `${p.name} is already a client at ${dest?.name || 'that location'} — added to their record`
      : `${p.name} transferred to ${dest?.name || 'location'}` })
  }

  // "No coverage" landed. The endpoint sent the email and — per Kevin's rule —
  // dismissed the lead ON SEND. Reuse transferredIds (the "left the routing
  // queue this session" set) so the row optimistically leaves, EXACTLY like a
  // transfer. But ONLY when the endpoint actually dismissed it: if the send
  // succeeded and the dismiss write did not (result.dismissed === false), the
  // email is out yet the row is still live in the DB — leave it on screen so the
  // surface matches the database, and say so, rather than hiding a row the
  // Realtime refetch would then bounce back ~1s later.
  function onNoCoverage(p, result) {
    setNoCoverageFor(null)
    if (result?.dismissed) {
      addTo(setTransferredIds, p.id)
      setToast({ kind: 'success', msg: `${p.name} emailed — removed from the routing queue` })
    } else {
      setToast({ kind: 'success', msg: `${p.name} emailed — but couldn't clear the queue, still showing` })
    }
  }

  // `dismissed` renders THIS SAME ROW in the set-aside state: identical
  // anatomy (avatar, name, status chip, tel:, detail line) so a dismissed lead
  // is recognisably the same person as the row someone remembers, with the
  // live action cluster swapped for one "Put back" and a line saying when — and
  // by whom, where that was ever recorded. Reusing Row rather than writing a
  // second row component is the #89 lesson applied to markup: two copies drift.
  // The Needs-transfer row's routing controls — see ROUTE_UNDO_MS.
  function RouteChoices({ p }) {
    const pending = pendingMove[p.id]
    const err = moveError[p.id]
    if (pending) {
      return (
        <span data-bee-route-pending={p.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}
          onClick={(ev) => ev.stopPropagation()}>
          <span style={{ fontSize: '12.5px', color: T.corp.deep, whiteSpace: 'nowrap' }}>Moving to {pending.destName}…</span>
          <button type="button" data-bee-route-undo className="bee-small-action"
            onClick={(ev) => { ev.stopPropagation(); undoMove(p) }}
            style={{ padding: '6px 12px', borderRadius: T.radius.pill, border: `1px solid ${T.corp.border}`, background: 'transparent', color: T.corp.fg, fontWeight: 600, cursor: 'pointer' }}>
            Undo
          </button>
        </span>
      )
    }
    const rs = routeSuggest[p.id]
    const s = rs?.status === 'ready' ? rs.suggestion : null
    const options = s?.options || []
    return (
      <span data-bee-route-choices style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-start', minWidth: 0, maxWidth: '100%' }}
        onClick={(ev) => ev.stopPropagation()}>
        {rs?.status === 'loading' && (
          <span data-bee-route-loading style={{ fontSize: '12px', color: T.ink.quiet }}>Finding closest hives…</span>
        )}
        {options.map((o) => {
          const destId = rs.locations?.[o.slug] || null
          const filled = !!o.highlighted
          return (
            <button key={o.slug} type="button" className="bee-chip-action" data-bee-route-chip={o.slug} aria-pressed={filled}
              title={s.kind === 'claimed' ? `Zip ${s.zip} is on ${o.name}'s list` : `Route to ${o.name}`}
              disabled={!destId || busyId === p.id}
              onClick={(ev) => { ev.stopPropagation(); startMove(p, destId, o.name) }}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: '5px',
                padding: '7px 12px', borderRadius: T.radius.pill,
                border: filled ? 'none' : `1px solid ${T.corp.border}`,
                background: filled ? T.corp.fill : 'transparent',
                color: filled ? T.corp.onFill : T.corp.fg,
                // .bee-chip-action releases the 16px button floor (globals.css)
                // to 13.5px; without it every chip rendered at 16px.
                fontSize: '13.5px', fontWeight: 600, lineHeight: 1, whiteSpace: 'nowrap',
                cursor: destId ? 'pointer' : 'not-allowed', opacity: destId ? 1 : 0.5,
              }}>
              {routeChipLabel(s.kind, o)}
            </button>
          )
        })}
        <button type="button" data-bee-route-other aria-label="Another location" className="bee-small-action"
          disabled={busyId === p.id}
          onClick={(ev) => { ev.stopPropagation(); setTransferFor(p) }}
          style={{ background: 'none', border: 'none', padding: '4px 2px', color: T.corp.fg, textDecoration: 'underline', cursor: 'pointer', whiteSpace: 'nowrap' }}>
          Another location…
        </button>
        <NoCoveragePill disabled={busyId === p.id}
          onClick={(ev) => { ev.stopPropagation(); setNoCoverageFor(p) }} />
        {err && (
          <span role="alert" data-bee-route-error style={{ flexBasis: '100%', fontSize: '12px', color: T.state.danger.fg }}>
            Couldn&apos;t move: {err}
          </span>
        )}
      </span>
    )
  }

  function Row({ p, family, pill, dismissed = false }) {
    const isTransfer = pill === 'Transfer'
    // Arrival pulse — the row rings once when it landed via Realtime. The
    // stamp is upsertRealtimePerson's `_realtimePulse`, REUSED rather than
    // re-derived: this row has no second opinion about what is new, and no
    // second highlight mechanism exists to drift from it.
    //
    // WINDOWED on purpose. `_realtimePulse` rides the person object until the
    // next refetch replaces it, so an unwindowed test would ring again every
    // time the row happens to remount — collapsing the Dismissed band, a
    // filter change, a band move. Comparing against a fresh clock means the
    // stamp only paints while it is genuinely fresh, and a remount minutes
    // later renders a calm row. Read at render (not the memoised `nowMs`,
    // which is a whole-screen snapshot) so the window is measured from the
    // moment this row actually paints.
    const pulsed = !!p._realtimePulse && (Date.now() - p._realtimePulse) < REALTIME_PULSE_MS
    // Per-section card nav (issue 134, Inbox follow-up): a row click hands its
    // SECTION's displayed row ids as the profile's siblings, so the card's ‹ ›
    // chevrons page card-to-card within this section in the on-screen order —
    // section-scoped for the same reason the client list is band-scoped. The
    // list is captured AT OPEN, deliberately: the section derivation
    // (soft-removal Sets + view filters) is Inbox-local, and a live recompute
    // would drop the open lead from its own list the moment a logged call
    // re-derives it New→Attempting — stranding the walk mid-worklist. The
    // trade: a row dispositioned mid-walk stays walkable. That is safe — the
    // profile fetches by id and soft removals are flags, never deletes — the
    // chevron just shows a lead that has since left the list.
    const sectionRows = dismissed ? dismissedRows : isTransfer ? transfer : pill === 'New' ? fresh : working
    // What we may say about the dismissal. Computed from the person in hand —
    // the sweep already shipped it — and worded by the shared module so this
    // row and the lead's card can never word it differently.
    const dismissFacts = dismissed
      ? (p.dismissal || describeDismissal(p.inboxDismissedAt, p.outreachTimeline || []))
      : null
    const dismissText = dismissFacts ? dismissalLine(dismissFacts, resolveActorName) : null
    const sent = freshlySent(p)
    // Send to Jobber is offered on every open enquiry, linked clients included
    // (Kevin, 2026-09-03): a returning client's new enquiry needs the same door
    // out of the Inbox as a stranger's. Only a send already made this session
    // hides it (the waiting state takes the slot). The send route matches the
    // existing Jobber client by email, so a linked person gets their request
    // on their own Jobber record.
    const canSend = !sent
    // Jobber-owns-deletion rule: ANY jobberRef (imported/linked client,
    // or this session's optimistic send) means the record's lifecycle
    // belongs to Jobber — excluded from selection, no junk affordance.
    const linked = !!p.jobberRef
    const checked = !linked && selectedIds.has(p.id)
    // tel: is the ONE shape from lib/phone.ts telHref (+1 and ten digits
    // for a US number); the visible label is displayPhone, (123) 456-7890.
    const phoneLabel = displayPhone(p.phone)
    const phoneTel = telHref(p.phone)
    // What they want — the webform request snippet (restored 7/24, Kevin). The
    // mapper carries leads.request_details as jobDetail; one muted line under
    // the contact line, truncated. Transfer rows keep their origin line instead.
    // ALWAYS rendered on non-transfer rows (#68): empty gets a quieter
    // placeholder in the same slot, so every row keeps the same height —
    // today's blanks are a legacy intake gap, not the steady state.
    const jobDetail = (p.jobDetail || '').trim()
    // "Back again" rows (a returning client's website resubmission): when the
    // form carried no details, the slot shows one short history line instead
    // of the placeholder — "Worked with you Apr 2025". jobDetail still wins.
    const backAgain = !isTransfer && isBackAgain(p)
    const historyLine = backAgain && !jobDetail ? workedWithYouLine(p) : ''
    // Assignee stack — who owns this lead (lead_assignees, plural). ids from the
    // sweep, initials from the roster. Up to 3 discs + '+N'; the whole set is the
    // hover title so no name is lost.
    const assigneeIds = Array.isArray(p.assignedTo) ? p.assignedTo : (p.assignedTo ? [p.assignedTo] : [])
    const assigneeStack = assigneeIds.length > 0 ? (
      <span title={assigneeIds.map(id => assigneeRoster.get(id) || 'Assigned').join(', ')}
        style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
        {assigneeIds.slice(0, 3).map((id, i) => (
          <span key={id} style={{ display: 'inline-flex', marginLeft: i ? '-8px' : 0 }}>
            <MiniAvatar id={id} name={assigneeRoster.get(id) || '?'} size="22px" font="10px" ring />
          </span>
        ))}
        {assigneeIds.length > 3 && (
          <span style={{ marginLeft: '4px', fontSize: '11px', color: `var(--text-muted, ${TEXT_MUTED})` }}>+{assigneeIds.length - 3}</span>
        )}
      </span>
    ) : null
    // The after-Send waiting state (issue 155) replaces the row's actions once
    // a lead is sent to Jobber. It resolves not on a timer but when the founded
    // engagement lands (the poll injects it and the row derives out of the
    // Inbox); settledSendIds carries the leads whose poll hit its cap, so the
    // copy softens to the calm close instead of ever spinning forever.
    const actions = dismissed ? (
      readOnly ? null : (
        /* The durable undo. .bee-small-action is load-bearing: the
           globals.css `button{font-size:16px!important}` floor silently
           discards an inline fontSize, and this class is the release stop —
           without it this row verb renders at 16px and towers over the row. */
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
          <button
            className="bee-small-action"
            data-testid={`put-back-${p.id}`}
            disabled={busyId === p.id}
            onClick={(ev) => { ev.stopPropagation(); putBackLead(p) }}
            style={{ ...dismissedVerb, opacity: busyId === p.id ? 0.5 : 1, cursor: busyId === p.id ? 'default' : 'pointer' }}>
            Put back
          </button>
          {/* Clearing the shelf. This is JUNK, not deletion: the lead goes to
              the Recycle Bin, which already exists and which
              isSoftRemovedFromInbox already excludes, so the row simply leaves.
              It rides markJunk — the Inbox's existing junk write — rather than
              a second path that could drift from it.
              ONE ROW AT A TIME, deliberately. There is no "bin all" here and
              must not be: a single click that empties a shelf of 40 is exactly
              the accident this whole piece of work exists to prevent.
              CONFIRM FIRST, like every other junk door: Bin opens the same
              in-menu confirm the ··· Mark as junk arms — same sentence, same
              buttons, same RowMenu portal anchored to Bin — and writes only
              on "Yes". It rides menuFor, so any menu close disarms it. */}
          <button
            className="bee-small-action"
            data-testid={`bin-${p.id}`}
            data-bee-menu-trigger={`bin-${p.id}`}
            title="Move to the Recycle Bin"
            disabled={busyId === p.id}
            onClick={(ev) => { ev.stopPropagation(); setMenuFor(menuFor === `bin-${p.id}` ? null : `bin-${p.id}`) }}
            style={{ ...dismissedVerb, opacity: busyId === p.id ? 0.5 : 1, cursor: busyId === p.id ? 'default' : 'pointer' }}>
            Bin
          </button>
          {menuFor === `bin-${p.id}` && (
            <RowMenu anchorId={`bin-${p.id}`} isMobile={isMobile} onClose={() => setMenuFor(null)}>
              <MenuConfirm
                testid="menu-confirm-junk"
                prompt={confirmPrompt('junk', p.name)}
                yes={CONFIRM_YES.junk}
                danger
                disabled={busyId === p.id}
                onConfirm={() => { setMenuFor(null); markJunk(p) }}
                onCancel={() => setMenuFor(null)} />
            </RowMenu>
          )}
        </span>
      )
    ) : sent ? (
      <SentWaiting settled={settledSendIds.has(p.id)} />
    ) : readOnly ? null : isTransfer ? (
      /* Needs-transfer row: the routing suggestion (the Slack card's, from
         the same function) as one-press chips, "Another location…" for
         anywhere else, and No coverage. The normal cluster (log call, Send to
         Jobber, ···) stays absent: a lead no location owns isn't ours to call
         or push to Jobber. Corporate-sand throughout, distinct from the teal
         controls that act on a lead the current location owns. */
      <RouteChoices p={p} />
    ) : (
      <>
        {/* Ghost cluster — Log call RECORDS a touchpoint (the tel: link
            in the secondary line is the one that dials). */}
        {pill === 'New' && (
          <GhostIconButton label="Log call" icon={IconPhone} disabled={busyId === p.id}
            onClick={(ev) => { ev.stopPropagation(); setTouchFor(p) }} />
        )}
        {canSend && (
          <GhostIconButton label="Send to Jobber" icon={IconSend} disabled={busyId === p.id}
            onClick={(ev) => { ev.stopPropagation(); onSendToJobber(p) }} />
        )}
        {/* Soft actions stay behind ··· — same overflow menu, rendered
            through the RowMenu portal (the card's overflow:hidden would
            amputate an in-card popover). The data attribute is how the
            portal finds its trigger to position to. */}
        <GhostIconButton label="More" icon={IconDots} disabled={busyId === p.id}
          data-bee-menu-trigger={p.id}
          onClick={(ev) => { ev.stopPropagation(); setMenuFor(menuFor === p.id ? null : p.id) }} />
        {menuFor === p.id && (
          <RowMenu anchorId={p.id} isMobile={isMobile} onClose={() => setMenuFor(null)}>
            {/* GROUPED AND EXPLAINED (Kevin, 2026-09-16). Six items, no
                visible order, no explanation, firing instantly — nobody could
                tell what Snooze, Dismiss and Junk did, or how Close differed
                from Junk. The wording and the grouping live in
                shared/leadDispositions so the client card cannot describe the
                same four actions differently.

                SNOOZE IS GONE FROM HERE. It had been used 8 times in the
                platform's life against 157 dismissals, for two of six slots.
                The COLUMN and every reader of it stay — 3 leads are snoozed
                right now and must wake naturally. See leadDispositions.

                CONFIRM BEFORE ACTING: the two that used to write instantly
                (Dismiss, Mark as junk) arm an in-menu confirm carrying the
                SAME sentence the row showed. The other two already open a
                step that explains itself first — the Network sheet spells out
                Add vs Move, the close wizard asks for a reason — so a confirm
                there would be a confirm before a confirm. */}
            {confirmFor && confirmFor.id === p.id ? (
              <MenuConfirm
                testid={`menu-confirm-${confirmFor.key}`}
                prompt={confirmPrompt(confirmFor.key, p.name)}
                yes={CONFIRM_YES[confirmFor.key]}
                danger={confirmFor.key === 'junk'}
                disabled={busyId === p.id}
                onConfirm={() => {
                  const k = confirmFor.key
                  setConfirmFor(null); setMenuFor(null)
                  if (k === 'dismiss') dismissLead(p)
                  else if (k === 'junk') markJunk(p)
                }}
                onCancel={() => setConfirmFor(null)} />
            ) : (
              <>
                <MenuGroupHeading>{DISPOSITION_GROUPS[0].heading}</MenuGroupHeading>
                <MenuRow disabled={busyId === p.id} testid="menu-dismiss"
                  onPick={() => setConfirmFor({ id: p.id, key: 'dismiss' })}
                  label={<><IconCheck size={13} />{DISPOSITIONS.dismiss.label}</>}
                  description={DISPOSITIONS.dismiss.description} />

                {/* The lead→Network door. NOT gated on `linked`: the
                    Jobber-owns-deletion rule covers junk and delete, and
                    neither Add nor Move deletes anything (Move only
                    soft-hides from this list). */}
                <MenuGroupHeading>{DISPOSITION_GROUPS[1].heading}</MenuGroupHeading>
                <MenuRow disabled={busyId === p.id} testid="menu-network"
                  onPick={() => { setMenuFor(null); setConvertFor(p) }}
                  label={<><IconUsers size={13} />{DISPOSITIONS.network.label}</>}
                  description={DISPOSITIONS.network.description} />

                {/* Close and junk look alike here and are OPPOSITES in the
                    data — Close keeps a real lost opportunity in reporting,
                    junk leaves reporting entirely. Both are gated the same
                    way: hidden on Jobber-linked rows (Jobber owns their
                    lifecycle) and, via the cluster above, on read-only
                    surfaces. */}
                {!linked && <MenuGroupHeading>{DISPOSITION_GROUPS[2].heading}</MenuGroupHeading>}
                {!linked && (
                  <MenuRow disabled={busyId === p.id} testid="menu-close"
                    onPick={() => { setMenuFor(null); setCloseLostFor(p) }}
                    label={<><IconCheck size={13} />{DISPOSITIONS.close.label}</>}
                    description={DISPOSITIONS.close.description} />
                )}
                {!linked && (
                  <MenuRow danger disabled={busyId === p.id} testid="menu-junk"
                    onPick={() => setConfirmFor({ id: p.id, key: 'junk' })}
                    label={DISPOSITIONS.junk.label}
                    description={DISPOSITIONS.junk.description} />
                )}
              </>
            )}
          </RowMenu>
        )}
      </>
    )
    return (
      <div className={pulsed ? 'bee-inbox-row bee-row-pulse' : 'bee-inbox-row'}
        onClick={() => {
          // A fired long-press already entered selection — swallow the
          // click that follows the pointer release.
          if (lpFired.current) { lpFired.current = false; return }
          // A dismissed row is never part of a batch — it is set aside, not
          // queued work — so the click always opens the record. That door
          // matters: Kevin found Courtney by opening her, not by scanning.
          if (selectMode && !dismissed) toggleSelect(p)
          else onOpenPerson(p, sectionRows.map(r => r.id))
        }}
        onPointerDown={() => { if (!dismissed) pressStart(p) }}
        onPointerUp={pressEnd} onPointerLeave={pressEnd} onPointerCancel={pressEnd}
        style={{ padding: isMobile ? '12px 14px' : '13px 16px', borderBottom: T.border.divider, cursor: 'pointer' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          {!readOnly && selectMode && !dismissed && (
            <input type="checkbox" checked={checked} disabled={linked}
              title={linked ? 'Managed in Jobber' : `Select ${p.name}`}
              aria-label={linked ? 'Managed in Jobber' : `Select ${p.name}`}
              onClick={(ev) => ev.stopPropagation()}
              onChange={() => toggleSelect(p)}
              style={{
                width: '16px', height: '16px', flexShrink: 0, margin: 0,
                accentColor: T.accent.fg,
                opacity: linked ? 0.35 : 1,
                cursor: linked ? 'not-allowed' : 'pointer',
              }} />
          )}
          <InitialsAvatar name={p.name} bg={family.bg} text={family.text} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <p title={p.name} style={{ fontSize: '14px', fontWeight: 600, color: `var(--text-primary, ${TEXT_PRIMARY})`, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {p.name}
            </p>
            {/* Compact secondary line (layout B) — ONE line: chip, then
                the tappable number. The phone truncates before anything
                wraps. Desktop age lives in the right-side cluster (one
                center line with the icons); mobile keeps it far right
                here, where the hint tail truncates before the date. */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '3px', minWidth: 0 }}>
              <StatusChip label={isTransfer ? 'Needs transfer' : pill} styleKey={isTransfer ? 'amber' : (pill === 'New' ? 'New' : 'Attempting')} />
              {/* "Back again" — a returning client's new website enquiry, on
                  their existing card. Same 'repeat' chip style the Board uses
                  for its Returning client chip; the Inbox's own wording. */}
              {backAgain && <StatusChip label="Back again" styleKey="repeat" />}
              {/* Needs-transfer rows show the lead's ORIGIN (where the global
                  form said it was) instead of a tappable number. */}
              {isTransfer && (
                <span title={transferOriginLine(p)} style={{
                  fontSize: '11px', color: `var(--text-muted, ${TEXT_MUTED})`,
                  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0,
                }}>
                  {transferOriginLine(p)}
                </span>
              )}
              {!isTransfer && phoneLabel && phoneTel && (
                <a className="bee-inbox-tel" href={phoneTel}
                  onClick={(ev) => ev.stopPropagation()}
                  style={{
                    color: T.accent.fg, textDecoration: 'none', fontSize: '11px',
                    display: 'inline-flex', alignItems: 'center', gap: '4px',
                    minWidth: 0, overflow: 'hidden',
                    // Expanded hit area (comfortable mobile tap) without
                    // growing the one-line layout.
                    padding: '7px 4px', margin: '-7px -4px',
                  }}>
                  <span style={{ color: `var(--text-muted, ${TEXT_MUTED})`, display: 'inline-flex', flexShrink: 0 }}><IconPhone size={11} /></span>
                  <span title={phoneLabel} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{phoneLabel}</span>
                </a>
              )}
              {isMobile && <AgeInline created={inboxAgeAnchor(p)} nowMs={nowMs} style={{ marginLeft: 'auto', minWidth: 0 }} />}
              {isMobile && assigneeStack}
            </div>
            {/* What they want — webform snippet (see jobDetail above), always
                present so the row rhythm stays even. Populated: title carries
                the FULL value — the one-line ellipsis is lossy and the row has
                no other way to read a long message. Empty: a quieter absence
                line (same muted token, softened + italic — must not read as
                content), deliberately NOT the record surfaces' add-affordance;
                this is a triage list. No title on the placeholder — a tooltip
                saying "no details" is noise. */}
            {/* The third line. On a dismissed row it carries the dismissal
                itself rather than the request snippet — this is the line the
                row exists to show, and it keeps the row's height identical to
                a live one. Wording comes from the shared module: a name only
                when one was genuinely recorded, otherwise the bare date. It
                NEVER renders "by system" or "by unknown". */}
            {dismissed ? (
              <p className="bee-inbox-detail" data-testid={`dismissed-line-${p.id}`} title={dismissText || undefined}
                style={{ fontSize: '11px', color: `var(--text-muted, ${TEXT_MUTED})`, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: '3px' }}>
                {dismissText}
              </p>
            ) : !isTransfer && (jobDetail ? (
              <p className="bee-inbox-detail" title={jobDetail}
                style={{ fontSize: '11px', color: `var(--text-muted, ${TEXT_MUTED})`, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: '3px' }}>
                {jobDetail}
              </p>
            ) : historyLine ? (
              <p className="bee-inbox-detail bee-inbox-history"
                style={{ fontSize: '11px', color: `var(--text-muted, ${TEXT_MUTED})`, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: '3px' }}>
                {historyLine}
              </p>
            ) : (
              <p className="bee-inbox-detail"
                style={{ fontSize: '11px', color: `var(--text-muted, ${TEXT_MUTED})`, opacity: 0.55, fontStyle: 'italic', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: '3px' }}>
                No request details yet
              </p>
            ))}
          </div>
          {!isMobile && (
            /* Alignment fix (direction C): date/relative + icons share
               ONE align-items:center row, whatever icons the row has —
               3 on New, ··· alone on linked Attempting. Only the icon
               sub-cluster swallows clicks; the age text still bubbles
               to the row like any other text. */
            <div style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: '10px' }}>
              {assigneeStack}
              <AgeInline created={inboxAgeAnchor(p)} nowMs={nowMs} />
              {/* Selection mode swaps the action cluster for checkboxes —
                  no per-row writes while a batch is being composed. */}
              {!selectMode && !isTransfer && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '2px' }} onClick={ev => ev.stopPropagation()}>
                  {actions}
                </div>
              )}
            </div>
          )}
        </div>
        {/* A Needs-transfer row's actions — the suggested-hive chips, Another
            location…, No coverage — get their OWN line under the details, at
            every width (20 Oct 2026). In the right-hand cluster, which never
            shrinks, three chips squeezed the name and details out of the row
            entirely and cut No coverage off at the edge. Here they wrap
            instead of overflowing, lined up under the name; the identity and
            details lines above keep exactly the shape of every other row. */}
        {isTransfer && !selectMode && actions && (
          <div data-bee-transfer-actions style={{ marginTop: '8px', paddingLeft: `calc(${T.avatar.identity} + 12px)`, minWidth: 0 }}
            onClick={ev => ev.stopPropagation()}>
            {actions}
          </div>
        )}
        {isMobile && !selectMode && !isTransfer && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '2px', marginTop: '6px', paddingLeft: '37px' }} onClick={ev => ev.stopPropagation()}>
            {actions}
          </div>
        )}
      </div>
    )
  }

  // The dismissed row's two verbs share one style so neither can drift into
  // looking more consequential than the other. Both carry .bee-small-action at
  // the call site — the globals.css 16px button floor silently discards an
  // inline fontSize, and that class is the release stop.
  const dismissedVerb = {
    padding: '0 12px', height: T.badge.height, borderRadius: T.radius.pill,
    border: T.border.control, background: 'transparent',
    color: T.ink.secondary, fontFamily: 'inherit', whiteSpace: 'nowrap',
  }
  const cardStyle = { background: T.surface.raised, border: T.border.card, boxShadow: T.shadow.card, borderRadius: T.radius.card, overflow: 'hidden' }
  // The unrouted queue lives in its OWN tinted container rather than a card in
  // the same stack: a left edge accent was too quiet, and these leads read as
  // the selected location's new leads sitting above its list. The CONTAINER is
  // the grouping — sand tint, own border, own radius — and the rows sit on
  // plain white cards inside it, so the tint (not the rows) carries the
  // "these belong to nobody yet" meaning.
  const corpShellStyle = {
    background: T.corp.bg,
    border: `1px solid ${T.corp.border}`,
    borderRadius: T.radius.card,
    padding: isMobile ? '12px' : '14px 14px 16px',
    scrollMarginTop: '12px',
  }
  // Dismissed shell — the SUNKEN ground. The whole point of the treatment is
  // that these rows must not read as work: raised+shadow is the card idiom for
  // "act on this", so the shelf sits BELOW the page surface instead, with no
  // lift at all. Same container grammar as the corporate shell above, different
  // meaning, no tint (this is quiet, not categorical).
  const dismissedShellStyle = {
    background: T.surface.sunken,
    border: T.border.thin,
    borderRadius: T.radius.card,
    padding: isMobile ? '12px' : '14px 14px 16px',
    scrollMarginTop: '12px',
  }
  // Rows inside the sunken shell: no shadow (it would lift them back into
  // reading as work) and the hairline in place of the card border.
  const dismissedCardStyle = { ...cardStyle, boxShadow: 'none', border: T.border.thin }
  // Rows inside the shell: the neutral card, minus the drop shadow (it would
  // muddy the tint) and with the shell's border in place of the card's.
  const transferCardStyle = { ...cardStyle, boxShadow: 'none', border: `1px solid ${T.corp.border}` }

  return (
    <div>
      <style>{`
        .bee-inbox-row:hover { background:${T.surface.hover} }
        .bee-inbox-row:last-child { border-bottom:none !important }
        .bee-ghost-btn:hover:not(:disabled) { color: var(--text-primary, ${TEXT_PRIMARY}) !important }
        .bee-ghost-btn:disabled { opacity:.45; cursor:default }
        .bee-inbox-tel:hover { text-decoration:underline !important; text-underline-offset:2px }
      `}</style>

      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
        {/* Selection entry — the column-header convention Kevin expects:
            a select-all checkbox at the TOP-LEFT above the rows' checkbox
            column (left inset matches the row padding so they line up).
            One gesture enters selection mode and select-alls; in mode
            it's tri-state (indeterminate on a partial selection). The
            other door in is a row long-press. */}
        {!readOnly && visibleRows.length > 0 && (
          <input type="checkbox" aria-label="Select all" title="Select all"
            disabled={selectableIds.size === 0}
            checked={selectMode && selCount > 0 && selCount === selectableIds.size}
            ref={(el) => { if (el) el.indeterminate = selectMode && selCount > 0 && selCount < selectableIds.size }}
            onChange={headerSelectAll}
            style={{
              width: '16px', height: '16px', flexShrink: 0,
              margin: 0, marginLeft: isMobile ? '14px' : '16px',
              accentColor: T.accent.fg,
              opacity: selectableIds.size === 0 ? 0.35 : 1,
              cursor: selectableIds.size === 0 ? 'not-allowed' : 'pointer',
            }} />
        )}
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Search name, email, phone, tag…"
          aria-label="Search inbox"
          style={{ flex: 1, minWidth: 0, boxSizing: 'border-box', padding: '8px 12px', borderRadius: T.radius.control, border: T.border.control, background: T.surface.raised, fontSize: '13px', fontFamily: 'inherit', color: T.ink.primary, outline: 'none' }}
        />
        <div style={{ position: 'relative', flexShrink: 0 }}>
          <FilterButton count={inboxFilterCount(filters)} open={fltOpen} onToggle={() => setFltOpen(v => !v)} label="Filter & sort" />
          <FilterPopover open={fltOpen} count={inboxFilterCount(filters)} onClear={clearFilters} onClose={() => setFltOpen(false)}>
            <FilterSection label="Sort">
              <SortRows value={inboxSort} onChange={(v) => setSort({ key: v })} options={INBOX_SORTS} />
            </FilterSection>
            {sourceOptions.length > 0 && (
              <FilterSection label="Source">
                {sourceOptions.map(k => (
                  <CheckRow key={k} label={k} checked={filters.sources.includes(k)}
                    onToggle={() => setFilters(f => ({ ...f, sources: f.sources.includes(k) ? f.sources.filter(v => v !== k) : [...f.sources, k] }))} />
                ))}
              </FilterSection>
            )}
            <FilterSection label="Contact">
              <CheckRow label="Has phone" checked={filters.hasPhone} onToggle={() => setFilters(f => ({ ...f, hasPhone: !f.hasPhone }))} />
              <CheckRow label="Has email" checked={filters.hasEmail} onToggle={() => setFilters(f => ({ ...f, hasEmail: !f.hasEmail }))} />
            </FilterSection>
            <FilterSection label="Touchpoints">
              <TogglePills value={filters.touchBand}
                options={[{ key: '0', label: '0' }, { key: '1-2', label: '1–2' }, { key: '3+', label: '3+' }]}
                onChange={(v) => setFilters(f => ({ ...f, touchBand: v }))} />
            </FilterSection>
            <FilterSection label="Age">
              <TogglePills prefix="Older than" value={filters.age}
                options={[{ key: 7, label: '>7d' }, { key: 14, label: '>14d' }]}
                onChange={(v) => setFilters(f => ({ ...f, age: v }))} />
            </FilterSection>
            <TagFilterSection tags={tags} rows={tagPool} picked={pickedTags} onToggle={toggleTag}
              emptyNote="No one in your Inbox is tagged yet — add tags from a lead's record." testId="inbox-tag-options" />
          </FilterPopover>
        </div>
      </div>

      {pickedTags.length > 0 && (
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '10px' }}>
          <TagFilterChips picked={pickedTags} tagById={tagById} onRemove={toggleTag} />
        </div>
      )}

      {/* Bulk action bar — select-all-visible (respects active filters),
          count chip, Remove (N) + Cancel; Remove always swaps in a confirm
          step (confirm-first for any N), Undo still follows. */}
      {!readOnly && selectMode && (
        <div role="toolbar" aria-label="Bulk actions"
          style={{
            display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '12px',
            padding: '8px 12px', background: T.surface.raised,
            border: T.border.card, boxShadow: T.shadow.card, borderRadius: T.radius.card,
          }}>
          <button onClick={toggleSelectAll} disabled={selectableIds.size === 0}
            style={{ padding: '5px 10px', borderRadius: T.radius.control, border: 'none', background: 'transparent', fontSize: '12px', fontWeight: 500, color: selectableIds.size === 0 ? T.ink.quiet : T.accent.fg, cursor: selectableIds.size === 0 ? 'default' : 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}>
            {selCount === selectableIds.size && selCount > 0 ? 'Clear selection' : `Select all (${selectableIds.size})`}
          </button>
          <span style={{ fontSize: '11px', fontWeight: 500, color: T.ink.secondary, background: T.surface.sunken, borderRadius: T.radius.pill, padding: '3px 10px', whiteSpace: 'nowrap' }}>
            {selCount} selected
          </span>
          <span style={{ flex: 1 }} />
          {confirmRemove && selCount > 0 ? (
            <>
              <span style={{ fontSize: '12px', color: T.ink.secondary }}>
                Remove {selCount} {selCount === 1 ? 'lead' : 'leads'}? They move to the Bin and drips stop.
              </span>
              <button onClick={bulkRemoveSelected} disabled={busyId === 'bulk'}
                style={{ padding: '6px 14px', borderRadius: T.radius.control, border: 'none', background: T.state.danger.strong, fontSize: '12px', fontWeight: 600, color: T.ink.inverse, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap', opacity: busyId === 'bulk' ? 0.6 : 1 }}>
                Remove {selCount}
              </button>
              <button onClick={() => setConfirmRemove(false)}
                style={{ padding: '6px 12px', borderRadius: T.radius.control, border: T.border.control, background: 'transparent', fontSize: '12px', color: T.ink.secondary, cursor: 'pointer', fontFamily: 'inherit' }}>
                Keep
              </button>
            </>
          ) : (
            <>
              {selCount > 0 && (
                <button onClick={requestRemove} disabled={busyId === 'bulk'}
                  style={{ padding: '6px 14px', borderRadius: T.radius.control, border: 'none', background: T.state.danger.strong, fontSize: '12px', fontWeight: 600, color: T.ink.inverse, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap', opacity: busyId === 'bulk' ? 0.6 : 1 }}>
                  Remove ({selCount})
                </button>
              )}
              <button onClick={exitSelect}
                style={{ padding: '6px 12px', borderRadius: T.radius.control, border: T.border.control, background: 'transparent', fontSize: '12px', color: T.ink.secondary, cursor: 'pointer', fontFamily: 'inherit' }}>
                Cancel
              </button>
            </>
          )}
        </div>
      )}

      {/* Hidden-by-filters strip — ABOVE the empty/sections branch so it shows
          whether the list is empty OR the transfer section is rendering. Its
          count is the badge − visible delta, so a badge of 1 over an empty
          list now has a plain, on-screen explanation. Gated on hidden > 0, not
          on the whole list being empty (the case FilteredEmpty missed). */}
      {!locationRequired && hiddenByFilters > 0 && (
        <HiddenByFiltersStrip count={hiddenByFilters} onClear={clearAll} searching={!!q} filtering={inboxFilterCount(filters) > 0} />
      )}

      {/* `!locationRequired &&` is load-bearing: on 'All Locations' there are no
          leads loaded, so all three buckets are empty and this generic empty
          state would win — showing "New inquiries land here" to someone whose
          inbox is full at every location. That reads as broken, which is the
          precise outcome the picker prompt exists to avoid. When a location is
          required, always fall through to the sections branch so the transfer
          queue and the prompt render. */}
      {!locationRequired && transfer.length === 0 && fresh.length === 0 && working.length === 0 && dismissedRows.length === 0 ? (
        hiddenByFilters > 0 ? null : (
        // A filter is nominally active but nothing New/Attempting is hidden by
        // it (hidden === 0 → no badge to contradict): FilteredEmpty still names
        // the active filter so a source/age that matches zero leads doesn't
        // read as "no leads exist". The strip owns the badge-reconciling case
        // above; this owns the genuinely-empty-but-filtered one.
        inboxFilterCount(filters) > 0 || q ? (
          q && inboxFilterCount(filters) === 0
            ? (
              <div style={{ padding: '36px', textAlign: 'center', color: T.ink.quiet, fontSize: '12px', border: T.border.dashedSoft, borderRadius: T.radius.inset }}>
                No inbox leads match “{search.trim()}”
              </div>
            )
            : <FilteredEmpty count={inboxFilterCount(filters)} onClear={clearAll} noun="inbox leads" />
        ) : (
        <div style={{ padding: '36px', textAlign: 'center', color: T.ink.quiet, fontSize: '12px', border: T.border.dashedSoft, borderRadius: T.radius.inset }}>
          New inquiries land here
        </div>
        )
        )
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
          {/* Needs transfer — ABOVE New/Attempting, ONLY when loc_other leads
              are in scope (self-gating to corp/admin). */}
          {transfer.length > 0 && (() => {
            const tq = pageOfQueue(transfer, transferPage)
            return (
            <div id="bee-inbox-sec-transfer" style={corpShellStyle}>
              {/* Says WHOSE these are before it says what to do with them —
                  the confusion this container exists to end is readers taking
                  them for the selected location's new leads. */}
              <p style={{ fontSize: '11px', fontWeight: 600, letterSpacing: '0.6px', textTransform: 'uppercase', color: T.corp.fg, display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ display: 'inline-flex', flexShrink: 0 }}><IconMapPin size={13} /></span>
                Corporate · Not yet routed · {transfer.length}
              </p>
              {/* Plain language, because the audience is not technical:
                  "unrouted" is our word, not theirs. */}
              <p style={{ fontSize: '12px', color: T.corp.deep, lineHeight: 1.5, margin: '5px 0 10px', maxWidth: '52ch' }}>
                These leads don&apos;t belong to any location yet. Route them to assign an owner.
              </p>
              <div style={transferCardStyle}>
                {tq.rows.map(p => <Row key={p.id} p={p} family={AMBER} pill="Transfer" />)}
              </div>
              {/* Ten at a time (Kevin, 30 Sept 2026) — the queue must not take
                  over the Inbox, and no lead may be unreachable. Oldest first,
                  so page 1 is who has waited longest. Hidden while everything
                  fits on one page. */}
              {tq.pages > 1 && (
                <div data-testid="transfer-pager" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', marginTop: '10px' }}>
                  <span style={{ fontSize: '12px', color: T.corp.deep }}>
                    Showing {tq.from}–{tq.to} of {tq.total} · longest waiting first
                  </span>
                  <span style={{ display: 'inline-flex', gap: '6px' }}>
                    {[['Previous', tq.hasPrev, tq.page - 1], ['Next', tq.hasNext, tq.page + 1]].map(([label, on, to]) => (
                      <button key={label} type="button" className="bee-small-action" disabled={!on}
                        aria-label={`${label} ten unrouted leads`}
                        onClick={() => setTransferPage(to)}
                        style={{
                          padding: '5px 12px', borderRadius: '6px', fontFamily: 'inherit', fontWeight: 600,
                          border: `1px solid ${T.corp.border}`, background: 'transparent', color: T.corp.fg,
                          cursor: on ? 'pointer' : 'default', opacity: on ? 1 : 0.4,
                        }}>
                        {label}
                      </button>
                    ))}
                  </span>
                </div>
              )}
            </div>
            )
          })()}
          {/* On 'All Locations' the New/Attempting sections have no records to
              show — no leads are loaded on that scope (Fix 2 Phase 4b). The
              Needs-transfer section ABOVE stays live, because unrouted leads
              belong to no location and routing them is the cross-location job
              this scope exists for. Everything below is per-location work. */}
          {locationRequired ? (
            <div style={{ padding: '44px 24px', textAlign: 'center', border: T.border.dashedSoft, borderRadius: T.radius.inset }}>
              <div style={{ fontSize: '22px', marginBottom: '8px' }}>📍</div>
              <p style={{ fontSize: '13.5px', fontWeight: 600, color: T.ink.strong, marginBottom: '6px' }}>
                The inbox works one location at a time
              </p>
              <p style={{ fontSize: '12.5px', color: T.ink.quiet, lineHeight: 1.6, maxWidth: '400px', margin: '0 auto 14px' }}>
                Unrouted leads show here on <strong>All Locations</strong>. Choose a
                location to work its new and in-progress leads.
              </p>
              {onOpenLocationPicker && (
                <button
                  onClick={onOpenLocationPicker}
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: '7px',
                    height: '32px', padding: '0 15px', borderRadius: T.radius.pill,
                    border: 'none', background: T.ink.primary, color: T.ink.inverse,
                    fontSize: '12.5px', fontWeight: 500, cursor: 'pointer', fontFamily: 'inherit',
                  }}
                >
                  <IconMapPin size={13} /> Choose a location
                </button>
              )}
            </div>
          ) : (
          <>
          <div id="bee-inbox-sec-new" style={{ scrollMarginTop: '12px' }}>
            {/* Named for the LOCATION, not just "New": the unrouted queue sits
                directly above, and an unlabelled section next to it invites
                exactly the reading that these are all one location's leads.
                Falls back to a bare "New" when the roster can't resolve the
                id — this branch never renders on 'all'. */}
            <SectionLabel glyph={<IconSparkles size={13} />} color={TEAL.text} label={locName ? `${locName} · New` : 'New'} count={fresh.length} hint="No Contact Yet" />
            {fresh.length > 0 ? (
              <div style={cardStyle}>
                {fresh.map(p => <Row key={p.id} p={p} family={TEAL} pill="New" />)}
              </div>
            ) : (
              <div style={{ padding: '20px', textAlign: 'center', color: T.ink.quiet, fontSize: '12px', border: T.border.dashedSoft, borderRadius: T.radius.inset }}>
                New inquiries land here
              </div>
            )}
          </div>

          <div>
            <SectionLabel glyph={<IconPhoneOutgoing size={13} />} color={BLUE.text} label="Attempting" count={working.length} hint="Working the Lead" />
            {working.length > 0 ? (
              <div style={cardStyle}>
                {working.map(p => <Row key={p.id} p={p} family={BLUE} pill="Attempting" />)}
              </div>
            ) : (
              <div style={{ padding: '20px', textAlign: 'center', color: T.ink.quiet, fontSize: '12px', border: T.border.dashedSoft, borderRadius: T.radius.inset }}>
                Leads you’ve reached out to appear here — log a call or email from any client
              </div>
            )}
          </div>

          {/* Dismissed — the third band. Same heading treatment as the two
              above, so the count is simply part of how the Inbox reads rather
              than something an owner has to go looking for. Absent entirely at
              zero: a permanent "DISMISSED · 0" would be chrome that never means
              anything, and the band exists to say something is here. */}
          {dismissedRows.length > 0 && (
            <div id="bee-inbox-sec-dismissed" data-testid="inbox-dismissed-section" style={{ scrollMarginTop: '12px' }}>
              <SectionLabel glyph={<IconCheck size={13} />} color={T.ink.secondary}
                label="Dismissed" count={dismissedRows.length} hint="Set aside — still live"
                expanded={dismissedExpanded} onToggle={toggleDismissed} />
              {dismissedExpanded && (
                <div style={dismissedShellStyle}>
                  {/* The reassurance leads, because the fear a dismissed lead
                      creates is "did I lose her?" and the answer is no. */}
                  <p style={{ fontSize: '12px', color: T.ink.secondary, lineHeight: 1.5, margin: '0 0 10px', maxWidth: '52ch' }}>
                    Still live leads, still on your Client List. Put anyone back who shouldn&apos;t have left — or bin the ones you&apos;re done with.
                  </p>
                  <div style={dismissedCardStyle}>
                    {dismissedRows.map(p => <Row key={p.id} p={p} family={TEAL} pill="New" dismissed />)}
                  </div>
                </div>
              )}
            </div>
          )}
          </>
          )}
        </div>
      )}

      {touchFor && !readOnly && (
        <TouchpointModal
          personName={touchFor.name}
          initialMethod="call"
          onClose={() => setTouchFor(null)}
          onSubmit={(payload) => logCall(touchFor, payload)}
        />
      )}

      {transferFor && !readOnly && (
        <TransferLeadModal
          person={{ id: transferFor.id, name: transferFor.name }}
          subline={transferOriginLine(transferFor)}
          preselectId={transferFor.routeInsteadId || null}
          onClose={() => setTransferFor(null)}
          onDone={(dest, result) => onTransferred(transferFor, dest, result)}
        />
      )}

      {noCoverageFor && !readOnly && (
        <NoCoverageModal
          person={{
            id: noCoverageFor.id,
            name: noCoverageFor.name,
            email: noCoverageFor.email,
            firstName: noCoverageFor.firstName || null,
            city: noCoverageFor.originCity || null,
            state: noCoverageFor.originState || null,
          }}
          subline={transferOriginLine(noCoverageFor)}
          onClose={() => setNoCoverageFor(null)}
          onDone={(result) => onNoCoverage(noCoverageFor, result)}
          onRouteInstead={(locationId) => {
            // A blocked lead: the zip is this hive's territory. Swap straight
            // into the transfer with it chosen.
            const p = noCoverageFor
            setNoCoverageFor(null)
            setTransferFor({ ...p, routeInsteadId: locationId })
          }}
        />
      )}

      {convertFor && !readOnly && (
        <NetworkConvertSheet
          person={{ id: convertFor.id, name: convertFor.name }}
          locationId={convertFor.locationId || null}
          onClose={() => setConvertFor(null)}
          setToast={setToast}
          onConverted={(res) => {
            // CONFIRMED rows only (§8.5), both directions:
            //   · the partner goes UP to the same partners state the Network
            //     tab reads, so it appears there without a reload
            //   · the lead columns go UP through onLeadPatched → people state,
            //     so a Move drops this row live. Also mirrored into the local
            //     dismissedIds set: `people` is a prop, and the section rebuild
            //     must not wait on the parent's re-render to stop showing a
            //     row the user just filed elsewhere.
            // ?. because HiveShell's onPartnerCreated defaults to null, and a
            // null prop beats a default parameter (defaults fire on undefined
            // only) — the seam is optional by design.
            if (res?.partner?.id) onPartnerCreated?.(res.partner)
            if (res?.lead_patch && Object.keys(res.lead_patch).length > 0) {
              onLeadPatched?.(convertFor.id, res.lead_patch)
              if (res.lead_patch.inbox_dismissed_at) addTo(setDismissedIds, convertFor.id)
            }
          }}
        />
      )}

      {/* issue 204 — Close — not interested. Reuses the engagement CloseLostWizard
          for the reason picker (labels from lookups closed_lost_reasons, threaded
          as closeLostReasons). engagementId is this lead's OPEN engagement if the
          board snapshot carries one — else null, and the wizard find-or-creates
          (reuse_open) so a lead that already HAS one closes it rather than founding
          a second. stopLeadDrips fires the lead-side drip/stage-email cancel. */}
      {closeLostFor && !readOnly && (
        <CloseLostWizard
          engagementId={(engagements.find(e => e.client_id === closeLostFor.id && !isTerminal(e.stage)) || {}).id || null}
          leadId={closeLostFor.id}
          mailchimpFor={{ locationId: closeLostFor.locationId, email: closeLostFor.email }}
          reasons={closeLostReasons}
          isMobile={isMobile}
          stopLeadDrips
          setToast={setToast}
          onCancel={() => setCloseLostFor(null)}
          onClosed={() => {
            addTo(setClosedLostIds, closeLostFor.id)
            setCloseLostFor(null)
          }}
        />
      )}
    </div>
  )
}

// components/hive/ClientProfile.jsx
// ─────────────────────────────────────────────────────────────
// The CLIENT-level card — v4 layout (card-restore build 2, Kevin's
// 7/10 mockup session; 840px desktop modal), top to bottom:
//   header   — avatar, name + derived-status chip, subtitle
//              '{location} · client since {Mon YYYY} · Jobber ↗';
//              prev/next chevrons (ONLY when the opener passed a
//              sibling ordering — the directory does; a panel swap
//              doesn't) + ··· on the right
//   METRIC BAND — full-bleed hairline row, tabular numerals:
//              Collected / Invoiced / Owing / Last touch. Owing spans
//              ALL engagements INCLUDING closed (the closed-debt drift
//              fix — the route aggregates own the math)
//   tabs     — Overview · Timeline (count) · Files (count)
//   Overview — TWO columns (stacks under ~700px):
//              LEFT  contact stack (phone/email/address/source — the
//                    Build-1 inline-edit components) + secondary
//                    contacts (display + tel:/mailto:) + tags (display
//                    pills; editing is Build 3) + assigned-to (display)
//                    + Preferences (marketing/snooze display; the
//                    nurture-drip row HIDES when the client has live
//                    business — v4 rule)
//              RIGHT pinned buzz → request details (pre-Jobber only) →
//                    engagements (repeat/new chips; closed rows keep
//                    Build-1 reason + note) → recent activity + composer
//   action bar — PINNED (sticky bottom): Call · Log touchpoint ·
//              Open in Jobber (or Send to Jobber pre-link). A new job for
//              an existing client starts from "Start a new job" on the
//              Engagements header (NewJobWizard), never from this bar.
// Fetches GET /api/clients/:id/profile on open.
//
// Overlay model: HiveShell holds ONE overlay slot — ClientProfile and
// EngagementPanel REPLACE each other (no stacking); two taps loop,
// zero modal piles.
//
// Source is EDITABLE here (Kevin's person-vs-deal split: source is
// first-touch, PERSON-scoped — this is its ONE edit home). Project
// type is deal-scoped and lives on the EngagementPanel masthead only —
// never duplicated here. Beta chunk.
// ─────────────────────────────────────────────────────────────
'use client'

import React, { useState, useEffect } from 'react'
import { CHIP_STYLES, stageDisplayLabel } from './shared/stageConfig'
import { isWrittenOff, writtenOffAmountText } from './shared/writtenOff'
import { T } from './shared/tokens'
import { describeDismissal, dismissalLine, stillNurturing, DISMISS_BUTTON_LABEL } from './shared/dismissalFacts'
import { deriveClientStatus, CLIENT_STATUS_META } from './shared/clientStatus'
import { deriveStatusChip, engagementValue, displayTitle, fmtMoney, daysSince, closedReasonLabel, vitalsAge, isUnsentEngagement, NOT_SENT_LABEL } from './shared/engagementStatus'
import StatusChip from '@/components/ui/StatusChip'
import MetricBand from './shared/MetricBand'
import {
  IconPhone, IconExternalLink, IconSend, IconChevronRight,
  IconInbox, IconFileText, IconHammer, IconFileInvoice, IconCheck, IconX, IconMapPin, IconCash, IconPencil,
} from '@/components/ui/icons'
import EditableDesc from './EditableDesc'
import OverlayShell from './OverlayShell'
import { useRecordReminder, RecordReminderList, ReminderBarButton, ReminderSetterPanel, reminderMenuItem } from './shared/Reminders'
import TouchpointModal from './TouchpointModal'
import NewJobWizard from './NewJobWizard'
import TransferLeadModal from './TransferLeadModal'
import NetworkConvertSheet from './NetworkConvertSheet'
import CloseLostWizard from './shared/CloseLostWizard'
import ContactField from './shared/ContactField'
import AddressField from './shared/AddressField'
import NameField from './shared/NameField'
import SourceField from './shared/SourceField'
import ReferrerField from './shared/ReferrerField'
import ContactsBlock from './shared/ContactsBlock'
import TagsRow from './shared/TagsRow'
import AssigneeCorner from './shared/AssigneeCorner'
import PreferencesBlock from './shared/PreferencesBlock'
import MailchimpIcon from './shared/MailchimpIcon'
import { mailchimpOpenFor } from '@/lib/mailchimp-rollout'
import { jobberClientUrl } from './shared/jobberLinks'
import Timeline from './shared/Timeline'
import CardTabs from './shared/CardTabs'
import PinnedBuzz from './shared/PinnedBuzz'
import InitialsAvatar from './shared/InitialsAvatar'
import NotesStream from './NotesStream'
import { MicroLabel, CardMenu, undoToast, ActionRow, actionBtn, rowActionBtn } from './shared/cardKit'
import useIsMobile from './shared/useIsMobile'
import FilesTab, { useClientFiles } from './shared/FilesTab'
import BeeLoader from './shared/BeeLoader'
import { upsertNote, replaceNote, removeNote } from './shared/noteStream'
import { makeNoteActionsFor } from './shared/noteActionsRule'
import { useLeadNotesRealtime } from '@/lib/use-lead-notes-realtime'
import { upsertContact } from './shared/contactStream'
import { DISPOSITIONS, DISPOSITION_GROUPS, TRANSFER_MENU, confirmPrompt, CONFIRM_YES, CONFIRM_NO } from './shared/leadDispositions'
import { canTransferLeads, transferBlockFor, TRANSFER_BLOCK_COPY } from '@/lib/lead-transfer-rule'
import { useLeadContactsRealtime } from '@/lib/use-lead-contacts-realtime'
import { telHref } from '@/lib/phone'
import DuplicateNotice from './shared/DuplicateNotice'
import { NEW_JOB_NOTE } from '@/lib/live-job-on-closed-card'

const QUIET = T.surface.sunken
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']

const monthYear = (iso) => {
  if (!iso) return null
  const d = new Date(iso)
  return isNaN(d) ? null : `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`
}

const STAGE_ICON = {
  'Request': IconInbox, 'Estimate': IconFileText,
  'Job in Progress': IconHammer, 'Final Processing': IconFileInvoice,
}

// siblings/onNavigate: the opener's natural ordering (e.g. the client
// directory's visible rows). When absent the prev/next chevrons hide —
// a panel→profile swap or a fresh create has no "next client".
export default function ClientProfile({ clientId, people = [], currentUserId = null, currentUserRole = null, onClose, onOpenEngagement = () => {}, onSendToJobber = null, onEngagementFounded = () => {}, setToast = () => {}, onLeadPatched = () => {}, onPartnerCreated = () => {}, onCallLogged = () => {}, lookupOptions = { sources: [], projectTypes: [] }, locationUsers = [], siblings = null, onNavigate = () => {}, onOpenClient = () => {}, jobberLinks = {}, readOnly = false, onReportProblem = () => {} }) {
  const [data, setData] = useState(null)
  const [loadErr, setLoadErr] = useState(null)
  const [tab, setTab] = useState('overview')
  const [showClosed, setShowClosed] = useState(false)
  const [showAllReferred, setShowAllReferred] = useState(false)
  const [puttingBack, setPuttingBack] = useState(false)
  // The touchpoint composer is the shared center modal (TouchpointModal)
  // — the old inline select+input+Log wedge is gone and its method/note
  // state went with it into the modal.
  const [touchOpen, setTouchOpen] = useState(false)
  const [newJobOpen, setNewJobOpen] = useState(false)
  // Transfer modal — the action bar's button for a loc_other lead, and (for
  // corporate) the ··· menu's "Transfer to another location" for any other.
  const [transferOpen, setTransferOpen] = useState(false)
  // "Add to Network" sheet + this client's Network twin, if any.
  const [convertOpen, setConvertOpen] = useState(false)
  // issue 204 — "Close — not interested" wizard open (card menu).
  const [closeLostOpen, setCloseLostOpen] = useState(false)
  // Bumped after a close-lost commits to re-pull the profile so the freshly
  // Closed Lost engagement (and the client's new status) reflects in place.
  const [reloadKey, setReloadKey] = useState(0)
  const [busy, setBusy] = useState(false)
  // Reminders — one state behind the list under the name, the gold bell in
  // the action bar and "Set a reminder" in the ··· menu. Keyed on clientId
  // (always present) so the hook runs before any early return.
  const reminder = useRecordReminder(clientId ? { key: 'lead_id', id: clientId } : null)
  const nowMs = Date.now()

  const isMobile = useIsMobile()

  useEffect(() => {
    let dead = false
    setData(null); setLoadErr(null)
    fetch(`/api/clients/${clientId}/profile`)
      .then(async r => { if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error || `HTTP ${r.status}`); return r.json() })
      .then(d => { if (!dead) setData(d) })
      .catch(e => { if (!dead) setLoadErr(String(e.message || e)) })
    return () => { dead = true }
  }, [clientId, reloadKey])

  // ── the Network twin ──
  // The link is one-directional — partners.customer_lead_id → leads.id, with
  // no leads.partner_id going back — so "is this client also in my Network?"
  // is a query, not a column on the profile payload. Deliberately kept that
  // way (one link column, one owner, nothing to drift). null = not loaded yet,
  // so the menu never flickers "Add to Network" onto someone already in it.
  const [networkTwin, setNetworkTwin] = useState(null)
  useEffect(() => {
    let dead = false
    setNetworkTwin(null)
    fetch(`/api/partners?customer_lead_id=${clientId}`)
      .then(r => r.ok ? r.json() : { rows: [] })
      .then(j => { if (!dead) setNetworkTwin((j.rows || [])[0] || false) })
      // Not load-bearing: a failed lookup just leaves the door open, and the
      // conversion route re-checks the link server-side before it writes.
      .catch(() => { if (!dead) setNetworkTwin(false) })
    return () => { dead = true }
  }, [clientId])

  // ── Assignees (plural) ──
  // Who owns this lead — the lead_assignees junction (the real model since
  // the project-type multi-assign build), resolved to names by the route.
  // Its own fetch, like the network twin: the profile payload's legacy
  // assigned_to/assigned_to_name is singular and doesn't see the junction.
  const [assignees, setAssignees] = useState([])
  useEffect(() => {
    let dead = false
    setAssignees([])
    fetch(`/api/leads/${clientId}/assignees`)
      .then(r => r.ok ? r.json() : { assignees: [] })
      .then(j => { if (!dead) setAssignees(Array.isArray(j.assignees) ? j.assignees : []) })
      .catch(() => { if (!dead) setAssignees([]) })
    return () => { dead = true }
  }, [clientId])

  const c = data?.client

  // The client's other addresses, held locally so an add / retire updates the
  // card without a refetch (the jobberLinks idiom). Seeded from the loaded
  // profile and re-seeded whenever a different client is loaded in.
  const [otherAddresses, setOtherAddresses] = useState([])
  useEffect(() => {
    setOtherAddresses(c?.former_addresses || c?.formerAddresses || [])
  }, [c?.id, c?.former_addresses, c?.formerAddresses])
  const agg = data?.aggregates
  const engagements = data?.engagements ?? []
  const open = engagements.filter(e => e.stage !== 'Closed Won' && e.stage !== 'Closed Lost')
  const closed = engagements.filter(e => e.stage === 'Closed Won' || e.stage === 'Closed Lost')
  const buzz = data?.buzz_notes ?? []
  const touches = data?.touchpoints ?? []
  const jobNotes = data?.job_notes ?? []
  const engTitleById = Object.fromEntries(engagements.map(e => [e.id, displayTitle(e)]))
  const clientFiles = useClientFiles({ leadId: c?.id || null })

  // Won roll-up from the profile's own (complete, current) engagement set —
  // same shape the hub-page sweep ships as person.wonEngagements.
  const won = engagements.filter(e => e.stage === 'Closed Won')
  const wonSummary = won.length > 0 ? {
    count: won.length,
    value: won.reduce((s, e) => s + (Number(e.total_paid) || Number(e.total_invoiced) || 0), 0),
    lastClosedAt: won.map(e => e.closed_at).filter(Boolean).sort().pop() || null,
  } : null
  const status = c ? deriveClientStatus(
    {
      // || not ??: the aggregate is always numeric once loaded, so ?? never
      // falls back — a $0 engagement sum must not mask the leads.paid_amount
      // denorm for the Past existence test (paidAmount > 0).
      id: c.id, email: c.email, phone: c.phone, paidAmount: agg?.lifetime_paid || c.paid_amount,
      created: c.created_at,
      outreachTimeline: touches.map(t => ({ type: t.kind, label: t.label, occurred_at: t.occurred_at })),
      wonEngagements: wonSummary,
      // Inbox rule — the profile's exit facts (lib/enquiry-exit.ts), built
      // server-side from EVERY Jobber child row, Network moves and closes, so
      // this chip agrees with the Inbox row. isJunk rides the row.
      enquiryFacts: c.enquiry_facts || null,
      importSource: c.import_source ?? null,
      isJunk: !!c.is_junk,
      jobberRef: c.jobber_client_id || null,
    },
    new Set(open.length > 0 ? [c.id] : []),
    nowMs,
  ) : null
  const statusMeta = status ? CLIENT_STATUS_META[status] : null
  const fam = statusMeta ? (CHIP_STYLES[statusMeta.styleKey] || CHIP_STYLES.gray) : CHIP_STYLES.gray

  // Live send-flip (the stale-button fix): a fresh send-to-jobber this
  // session lands { jobber_client_id } in jobberLinks[clientId] BEFORE the
  // next profile refetch, so the gate reads the server column OR the live
  // patch — the Send button flips to "Open in Jobber" in place, no reload.
  const linkPatch = jobberLinks[clientId] || null
  const effJobberClientId = c?.jobber_client_id || linkPatch?.jobber_client_id || null
  const jobberLinked = !!effJobberClientId
  // CLIENT-level deep link — /clients/{jobber_client_id} (classic's
  // pattern). Never derived from a child record's URL: the profile
  // route doesn't ship child *_url columns, and even if it did, a
  // client link that lands on one arbitrary job would be wrong.
  const jobberHref = jobberClientUrl(effJobberClientId)

  // Needs-transfer: a loc_other global-form lead corp/admin can route to a
  // real location. location_id is the slug string; the profile route already
  // 403s a franchise user viewing a loc_other lead, and the transfer endpoint
  // is the load-bearing gate, so surfacing the action on the slug is enough.
  const atLocOther = c?.location_id === 'loc_other'
  // "Start a new job" (Engagements header) — a linked client's second
  // piece of work, through NewJobWizard. Same gates as the action bar's Send.
  const canStartNewJob = !!c && jobberLinked && !readOnly && !atLocOther && !!onSendToJobber
  // A card that has not reached Jobber. A send made this session for THIS
  // card (jobberLinks carries its engagement_id) counts as sent before the
  // refetch brings the request home.
  const unsent = (e) => isUnsentEngagement(e) && linkPatch?.engagement_id !== e.id
  // The wizard's founded row lands on this card at once (the real row the
  // route returned), and goes up to the board the same way.
  const addFoundedEngagement = (row) => {
    const withLists = { service_requests: [], quotes: [], jobs: [], invoices: [], assessments: [], ...row }
    setData(d => d ? { ...d, engagements: [withLists, ...(d.engagements || []).filter(e => e.id !== row.id)] } : d)
    onEngagementFounded(withLists)
  }
  const transferSubline = c
    ? [
        [[c.city, c.state].filter(Boolean).join(', '), c.zip].filter(Boolean).join(' '),
        c.project_type,
        atLocOther ? 'from global form' : (c.location_name ? `at ${c.location_name}` : null),
      ].filter(Boolean).join(' · ')
    : ''
  // TRANSFER A LEAD THAT ALREADY HAS A HOME — corporate only (the RAW role,
  // like the note rule above; view-as flips it, and the route re-checks
  // regardless). The item is DRAWN even when the lead cannot move, saying why
  // in its own row: a Transfer that is simply absent is what sent Kevin to the
  // database. The route refuses those leads whatever is drawn here.
  const canTransferHere = !!c && !readOnly && !atLocOther && canTransferLeads(currentUserRole)
  const transferBlock = c
    ? transferBlockFor({
        inJobber: jobberLinked || !!c.jobber_request_id || !!c.jobber_job_id,
        engagementCount: engagements.length,
      })
    : null

  const tags = data?.tags ?? []
  const lastTouchTs = touches.reduce((m, t) => Math.max(m, new Date(t.occurred_at).getTime() || 0), 0) || null
  // Earliest engagement anchors the repeat/new chips: everything after
  // the first is repeat business; the first chips New while it's fresh.
  const earliestEngId = engagements.length
    ? [...engagements].sort((a, b) => new Date(a.created_at) - new Date(b.created_at))[0].id
    : null
  const engChip = (e) => {
    if (!earliestEngId) return null
    if (e.id !== earliestEngId) return { label: 'Repeat', styleKey: 'teal' }
    if (daysSince(e.created_at, nowMs) < 30) return { label: 'New', styleKey: 'gray' }
    return null
  }

  // Prev/next within the opener's ordering (chevrons hide without one).
  const sibIdx = siblings ? siblings.indexOf(clientId) : -1
  const prevId = sibIdx > 0 ? siblings[sibIdx - 1] : null
  const nextId = sibIdx >= 0 && sibIdx < (siblings?.length ?? 0) - 1 ? siblings[sibIdx + 1] : null

  async function patchLead(patch) {
    const res = await fetch(`/api/leads/${c.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
    if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || `HTTP ${res.status}`)
  }

  // "Put back" from the card. Same single write the Inbox's toast Undo has
  // always done — patch inbox_dismissed_at to null — reached from a place that
  // is still there tomorrow. No confirm: restoring is safe, and this is one
  // lead, not a batch. The card is the door that actually found Courtney
  // Grady, so it carries the action rather than only reporting the state.
  async function putBackFromCard() {
    if (!c) return
    setPuttingBack(true)
    try {
      await patchLead({ inbox_dismissed_at: null })
      setData(d => d ? { ...d, client: { ...d.client, inbox_dismissed_at: null } } : d)
      onLeadPatched(c.id, { inbox_dismissed_at: null })
      setToast({ kind: 'success', msg: `${c.name} is back in the Inbox` })
    } catch (e) {
      setToast({ kind: 'error', msg: `Put back failed: ${e.message}` })
    } finally {
      setPuttingBack(false)
    }
  }

  // Posted from the pinned buzz band (append-only; it owns the draft,
  // we own the notes array + optimistic prepend).
  async function addBuzzNote(text) {
    if (!text || !c) return
    try {
      const res = await fetch('/api/lead-notes', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lead_id: c.id, kind: 'buzz', text }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j?.error || `HTTP ${res.status}`)
      setData(d => upsertNote(d, j.note))
    } catch (e) { setToast({ kind: 'error', msg: `Note failed: ${e.message}` }) }
  }

  // Client-level note (kind='job', no engagement_id) — stays with the
  // person; engagement notes live with their engagement.
  async function addNote(text) {
    if (!text || !c) return
    try {
      const res = await fetch('/api/lead-notes', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lead_id: c.id, kind: 'job', text }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j?.error || `HTTP ${res.status}`)
      setData(d => upsertNote(d, j.note))
    } catch (e) { setToast({ kind: 'error', msg: `Note failed: ${e.message}` }) }
  }

  // ── someone ELSE's note, live ────────────────────────────────
  // Two bees on one client could not see each other write. A note touches
  // neither the leads row nor touchpoints, so neither existing channel had an
  // event to carry it; this is its own subscription for that reason.
  //
  // It lands through upsertNote — the SAME merge the two composers above now
  // use — so there is one opinion about how a note joins this card. That is
  // also the whole duplicate guard: the author's own note is already in state
  // when their INSERT comes back down the socket, and a bucket that already
  // holds the id keeps the data reference it had.
  //
  // Scoped to THIS client by the channel's lead_id filter, so a note on
  // another client never reaches the handler; the row's own lead_id is
  // re-checked inside the hook regardless.
  useLeadNotesRealtime(clientId, React.useCallback((row) => {
    setData(d => upsertNote(d, row))
  }, []))

  // ── someone ELSE's secondary contact, live ───────────────────
  // Third table with the same gap: a contact writes to lead_contacts and
  // touches neither the leads row nor anything else a channel watches, so one
  // bee adding the husband's mobile was invisible to another on the same card.
  //
  // upsertContact is the single opinion about how an ARRIVING contact joins
  // the list, and it refuses an id the list already holds — which is the whole
  // duplicate guard, since the author's own row is in state before their
  // INSERT echoes back. ContactsBlock keeps its own array contract for local
  // edits (add, edit and remove cannot be one insertion); the two converge
  // because this one never overwrites what is already there.
  useLeadContactsRealtime(clientId, React.useCallback((row) => {
    setData(d => upsertContact(d, row))
  }, []))

  // ── editing and deleting a note ──────────────────────────────
  // The rule itself lives in shared/noteActionsRule — EngagementPanel's
  // Recent activity spends the SAME one, so the two screens cannot disagree
  // about who may act or about which stream items are notes at all. All this
  // supplies is where the answer lands: the card's buzz_notes / job_notes
  // buckets.
  //
  // currentUserId / currentUserRole arrive as PROPS, never from React
  // context: §8.5 (pinned by beta-card-tabs) keeps card pieces context-free
  // so they can be mounted anywhere. That guard greps this whole FILE for the
  // hook's name, prose included — so this comment does not spell it either.
  const noteActionsFor = React.useMemo(() => makeNoteActionsFor({
    currentUserId,
    currentUserRole,
    onEdited: (row) => setData(d => replaceNote(d, row)),
    onDeleted: (id) => setData(d => removeNote(d, id)),
    setToast,
  }), [currentUserId, currentUserRole, setToast])

  // Boolean return feeds EditableDesc's inline-edit standard: false
  // keeps the textarea open with the draft after the optimistic revert.
  async function saveReqDetails(text) {
    if (!c) return false
    const prev = c.request_details
    setData(d => d ? { ...d, client: { ...d.client, request_details: text || null } } : d)
    try {
      await patchLead({ request_details: text || null })
      setToast({ kind: 'success', msg: 'Description saved' })
      return true
    } catch (e) {
      setData(d => d ? { ...d, client: { ...d.client, request_details: prev } } : d)
      setToast({ kind: 'error', msg: `Save failed: ${e.message}` })
      return false
    }
  }

  // Called by TouchpointModal with the composed payload. This used to
  // fabricate an `id: tmp-<now>` row and throw the server's away — a
  // landmine, because that id can never match the echo the next refetch
  // brings back, so the moment it was handed up to the shell the person
  // would carry the touchpoint TWICE, forever. It reads the real row
  // now, exactly like EngagementPanel, which is what makes the hand-up
  // below safe (applyTouchpoint dedupes on the server id).
  // `status` is the optional outcome and rides ONLY when picked.
  async function logTouchpoint({ method, status, notes }) {
    if (!c) return
    setBusy(true)
    try {
      const res = await fetch('/api/touchpoints', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lead_id: c.id, kind: 'reach_out', label: 'Reach-out', method, ...(status ? { status } : {}), notes: notes || null }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j?.error || `HTTP ${res.status}`)
      setTouchOpen(false)
      if (j.touchpoint) {
        setData(d => d ? { ...d, touchpoints: [{ ...j.touchpoint, user_label: 'You' }, ...d.touchpoints] } : d)
        // Same seam the Inbox and the engagement card use: the CONFIRMED
        // row goes up so the person re-derives in every lens this session.
        onCallLogged(c.id, j.touchpoint)
      }
      setToast({ kind: 'success', msg: 'Touchpoint logged' })
    } catch (e) { setToast({ kind: 'error', msg: `Touchpoint failed: ${e.message}` }) }
    finally { setBusy(false) }
  }

  // Manual founding — POST /api/engagements (founded_by='manual'), then
  // swap straight to the new engagement's panel (same overlay slot).

  // Reopen (resurrect) a Closed LOST engagement — the server route
  // re-derives the correct open stage from the records (Closed Won stays
  // out of scope; no button is rendered for it). Updates the row in place
  // so it moves back to the open list without a full reload.
  async function reopenEngagement(engId, ev) {
    ev?.stopPropagation?.()
    setBusy(true)
    try {
      const res = await fetch(`/api/engagements/${engId}/reopen`, { method: 'POST' })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j?.error || `HTTP ${res.status}`)
      setData(d => d ? { ...d, engagements: (d.engagements || []).map(e => e.id === engId ? { ...e, stage: j.stage, closed_at: null, closed_reason: null, closed_note: null, nurture_started_at: null } : e) } : d)
      setToast({ kind: 'success', msg: `Reopened · ${j.stage}` })
    } catch (e) { setToast({ kind: 'error', msg: `Reopen failed: ${e.message}` }) }
    finally { setBusy(false) }
  }

  // ── Dismiss, from the card ───────────────────────────────────
  // Inbox-only until now. It writes the SAME field, logs the SAME audit
  // touchpoint with the SAME label and actor, and raises the SAME undo toast
  // as the Inbox row action — including actor:'session', without which the
  // row records WHEN but never WHO (the gap that left 84 historical
  // dismissals unattributable).
  //
  // WHAT "DISMISS" MEANS OFF THE INBOX, since the card opens from the client
  // list and from an engagement too: the same thing. The field is
  // inbox_dismissed_at and the effect is always "leaves the Inbox worklist,
  // stays a live client" — it is a property of the LEAD, not of the screen
  // you happened to be on. So the approved wording holds unchanged
  // everywhere: "your worklist" is the Inbox whether or not you are looking
  // at it. Nothing about the copy needed a second version.
  async function dismissLead() {
    if (!c) return
    try {
      await patchLead({ inbox_dismissed_at: new Date().toISOString() })
      onLeadPatched(c.id, { inbox_dismissed_at: new Date().toISOString() })
      // Audit trail, fire-and-forget exactly as the Inbox does it: the
      // dismissal itself has already landed and must not fail on the log.
      fetch('/api/touchpoints', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lead_id: c.id, kind: 'system', method: 'system', label: DISMISS_BUTTON_LABEL, actor: 'session' }),
      }).then(r => { if (!r.ok) console.warn('Failed to log dismiss touchpoint') })
        .catch(() => console.warn('Failed to log dismiss touchpoint'))
      setToast(undoToast('Dismissed', async () => {
        try {
          await patchLead({ inbox_dismissed_at: null })
          onLeadPatched(c.id, { inbox_dismissed_at: null })
          setToast({ kind: 'success', msg: `${c.name} restored` })
        } catch (e) { setToast({ kind: 'error', msg: `Undo failed: ${e.message}` }) }
      }, 6000))
    } catch (e) { setToast({ kind: 'error', msg: `Dismiss failed: ${e.message}` }) }
  }

  async function markJunk() {
    if (!c) return
    try {
      await patchLead({ is_junk: true })
      onLeadPatched(c.id, { is_junk: true })
      setToast(undoToast('Marked as junk', async () => {
        try {
          await patchLead({ is_junk: false })
          onLeadPatched(c.id, { is_junk: false })
          setToast({ kind: 'success', msg: `${c.name} restored` })
        } catch (e) { setToast({ kind: 'error', msg: `Undo failed: ${e.message}` }) }
      }, 6000))
    } catch (e) { setToast({ kind: 'error', msg: `Junk failed: ${e.message}` }) }
  }

  // Contact save landed: merge into the profile's own state, prepend the
  // route's audit touchpoint(s) so Recent activity shows the change
  // instantly, and hand the lead columns UP (onLeadPatched →
  // leadColsToPersonFields → people state) so inbox/directory/reopened
  // cards reflect it without a reload.
  const contactSaved = (cols, resp) => {
    const activity = (resp?.contact_activity || []).map(t => ({ ...t, user_label: 'You' }))
    setData(d => d ? {
      ...d,
      client: { ...d.client, ...cols },
      touchpoints: activity.length ? [...activity, ...d.touchpoints] : d.touchpoints,
    } : d)
    onLeadPatched(c.id, cols)
  }

  // A card with a new job in Jobber (ruling 2, 2026-11-21) is never folded
  // away under "Show more closed": it is the one row the owner must see.
  const closedVisible = showClosed ? closed : closed.filter((e, i) => i < 2 || e.new_job_in_jobber)

  // Client-WIDE recent slice — job notes (client-level + engagement-
  // scoped, the latter tagged) + touchpoints (tagged when scoped).
  const stream = [
    ...jobNotes.map(n => ({ t: 'note', ts: n.created_at, tag: n.engagement_id ? engTitleById[n.engagement_id] : null, ...n })),
    ...touches.map(tp => ({ t: 'touch', ts: tp.occurred_at, tag: tp.engagement_id ? engTitleById[tp.engagement_id] : null, ...tp })),
  ].sort((a, b) => new Date(b.ts) - new Date(a.ts)).slice(0, 8)

  // LEFT column — the person: contact stack, secondary contacts, tags,
  // assigned-to, preferences. All display/inline-edit; no new writes.
  const leftCol = c && (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '18px', minWidth: 0 }}>
      <div style={{ background: QUIET, border: T.border.divider, borderRadius: T.radius.inset, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '7px' }}>
        <MicroLabel>Contact</MicroLabel>
        {/* Phone/email/address: click-to-edit (shared ContactField +
            AddressField); values stay live tel:/mailto: links. Source
            is the person-scoped first-touch — its ONE edit home. */}
        <ContactField kind="phone" leadId={c.id} value={c.phone} onSaved={contactSaved} setToast={setToast} readOnly={readOnly} />
        <ContactField kind="email" leadId={c.id} value={c.email} onSaved={contactSaved} setToast={setToast} readOnly={readOnly} />
        <AddressField leadId={c.id} value={{ address: c.address, city: c.city, state: c.state, zip: c.zip }} onSaved={contactSaved} setToast={setToast} readOnly={readOnly} jobberLinked={!!effJobberClientId}
          formerAddresses={otherAddresses}
          addressLabel={c.address_label || null}
          addressLabelNote={c.address_label_note || null}
          onAddressesChanged={setOtherAddresses} />
        <SourceField
          leadId={c.id}
          value={c.source}
          options={lookupOptions.sources}
          onSaved={cols => { setData(d => d ? { ...d, client: { ...d.client, ...cols } } : d); onLeadPatched(c.id, cols) }}
          setToast={setToast}
          readOnly={readOnly}
        />
        <ReferrerField
          lead={c}
          locationUuid={c.location_uuid}
          people={people}
          onApply={fields => setData(d => d ? { ...d, client: { ...d.client, ...fields } } : d)}
          onSaved={cols => onLeadPatched(c.id, cols)}
          onPartnerCreated={onPartnerCreated}
          setToast={setToast}
          readOnly={readOnly}
        />
        {/* Reverse direction — leads this client referred. The count is
            the FULL server total (referred_us_total); the rows are the
            capped page. A prolific referrer collapses to the first few
            with a "show all" toggle, and if the total exceeds what the
            route returned we say so honestly. */}
        {(() => {
          const rows = data.referred_us || []
          if (rows.length === 0) return null
          const total = data.referred_us_total ?? rows.length
          const REVERSE_INITIAL = 6
          const shown = showAllReferred ? rows : rows.slice(0, REVERSE_INITIAL)
          const hiddenLocal = rows.length - shown.length
          const beyondCeiling = total - rows.length // referrals past the fetch cap
          return (
            <div style={{ marginTop: '2px' }}>
              <p style={{ fontSize: '11px', fontWeight: 500, color: T.ink.muted, letterSpacing: '0.6px', textTransform: 'uppercase', marginBottom: '3px' }}>
                Referred us · {total}
              </p>
              {shown.map(r => (
                <p key={r.id} style={{ fontSize: '12px', color: T.ink.primary }}>{r.name}</p>
              ))}
              {hiddenLocal > 0 && (
                <button type="button" className="bee-small-action" onClick={() => setShowAllReferred(true)}
                  style={{ border: 'none', background: 'transparent', padding: '2px 0 0', font: 'inherit', fontSize: T.badge.actionFont, cursor: 'pointer', color: T.ink.muted, borderBottom: T.border.underline }}>
                  Show {hiddenLocal} more
                </button>
              )}
              {showAllReferred && beyondCeiling > 0 && (
                <p style={{ fontSize: '11px', color: T.ink.quiet, marginTop: '3px' }}>
                  Showing first {rows.length} of {total}
                </p>
              )}
            </div>
          )
        })()}
      </div>

      {/* Secondary contacts — full CRUD (build 3) via the existing
          lead-contacts routes; inline-edit standard. */}
      <ContactsBlock
        leadId={c.id}
        contacts={data.contacts || []}
        onChange={next => setData(d => d ? { ...d, contacts: next } : d)}
        setToast={setToast}
        readOnly={readOnly}
      />

      {/* Tags — PickerModal (tag system 2A): lead_tags junction writes
          over THE one tag list shared with Network people (lib/tags.ts);
          the modal fetches its own scoped vocabulary, so no options
          threading. */}
      <TagsRow
        leadId={c.id}
        locationId={c.location_uuid || null}
        tags={tags}
        onChange={next => {
          setData(d => d ? { ...d, tags: next } : d)
          // Up to the people list, so Everyone's tag filter agrees with
          // the record without a reload (leadPatchMap: tag_ids → tagIds).
          onLeadPatched(c.id, { tag_ids: next.map(t => t.id) })
        }}
        setToast={setToast}
        readOnly={readOnly}
      />

      {/* Assignees no longer live in this column — they moved to the
          record's top-right corner (Kevin 7/24), where the avatar cluster
          is also the click-to-assign affordance (AssigneeCorner in the
          header below). The left column is the person's contact stack;
          ownership reads as identity chrome in the corner, not a labelled
          row here. */}

      {/* Preferences — LIVE toggles (build 3): marketing opt-out
          (confirmed), snooze set/unset, drip pause/activate; the
          nurture-drip row hides with live business (v4 rule). */}
      <PreferencesBlock
        client={c}
        openCount={open.length}
        nowMs={nowMs}
        onPatched={cols => {
          setData(d => d ? { ...d, client: { ...d.client, ...cols } } : d)
          onLeadPatched(c.id, cols)
        }}
        setToast={setToast}
        readOnly={readOnly}
      />
    </div>
  )

  // RIGHT column — the business: buzz, request details (pre-Jobber),
  // engagements, activity.
  const rightCol = c && (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '18px', minWidth: 0 }}>
      {/* Pinned buzz — the client's standing note; the panel's masthead
          links here (View profile) rather than duplicating it. */}
      <PinnedBuzz notes={buzz} onPost={addBuzzNote} emptyLabel="Add a note about this client" nowMs={nowMs} readOnly={readOnly} noteActionsFor={noteActionsFor} />

      {/* Request details — the SAME field the Inbox edits and
          foundEngagement seeds from. ALL clients, Jobber-linked included
          (#69): the old !jobberLinked gate was a pre-Jobber provenance
          framing, but the field is first-class — Jobber never reads or
          writes it (the import excludes it on both branches), so a manual
          entry here is safe from sync, linked records included. Empty →
          EditableDesc's dashed add-slot. */}
      <div>
        <MicroLabel>Request details</MicroLabel>
        <EditableDesc text={c.request_details} showEmpty onSave={saveReqDetails} readOnly={readOnly} />
      </div>

      {/* Engagements — "Start a new job" sits on this header, beside the
          work it adds to, and NOT in the action bar where "+ New engagement"
          was. It opens NewJobWizard: say what the work is (required), which
          address, what they said — then Send to Jobber now (the same Send
          to Jobber window, with the new card attached) or Save and send
          later. It replaced "New job in Jobber" (2026-09-26), which went
          straight to the send and captured nothing. Linked clients only: an
          unlinked client's first job is the action bar's Send to Jobber.
          A card that never reached Jobber reads "Not sent to Jobber" and
          carries its own Send to Jobber, right on the row. */}
      <div>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' }}>
          <MicroLabel>Engagements · {agg?.total_count ?? engagements.length} · {agg?.open_count ?? open.length} open</MicroLabel>
          {canStartNewJob && (
            <button type="button" aria-label="Start a new job" disabled={busy} onClick={() => setNewJobOpen(true)}
              style={{ ...rowActionBtn(), gap: '5px', color: T.accent.fg }}>
              <IconPencil size={12} /> Start a new job
            </button>
          )}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {open.map(e => {
            const notSent = unsent(e)
            // deriveStatusChip already says "Not sent to Jobber" for a row
            // carrying its request list; the live-send override above wins.
            const derived = deriveStatusChip(e, { nowMs })
            const chip = notSent ? { label: NOT_SENT_LABEL, styleKey: 'amber' }
              : (derived?.label === NOT_SENT_LABEL ? null : derived)
            const StageIcon = STAGE_ICON[e.stage] || IconInbox
            const value = engagementValue(e)
            const statusColor = chip ? (CHIP_STYLES[chip.styleKey] || CHIP_STYLES.gray).text : T.ink.muted
            return (
              <div key={e.id} onClick={() => onOpenEngagement(e)} data-unsent={notSent ? '1' : undefined}
                style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 12px', background: T.surface.raised, border: notSent ? `1px dashed ${CHIP_STYLES.amber.text}` : T.border.divider, borderRadius: T.radius.control, cursor: 'pointer' }}>
                <span style={{ color: (CHIP_STYLES[e.stage] || CHIP_STYLES.gray).text, display: 'inline-flex', flexShrink: 0 }}><StageIcon size={15} /></span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <p title={displayTitle(e)} style={{ fontSize: '13px', fontWeight: 500, color: T.ink.primary, fontVariantNumeric: T.type.tabular, letterSpacing: T.type.trackTitle, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {displayTitle(e)}{value != null ? ` · ${fmtMoney(value)}` : ''}
                  </p>
                  {(e.description || '').trim() && (
                    <p title={e.description.trim().split('\n')[0]} style={{ fontSize: '11px', color: T.ink.muted, marginTop: '1px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {e.description.trim().split('\n')[0]}
                    </p>
                  )}
                  {chip && <p style={{ fontSize: '11px', fontWeight: 500, color: statusColor, marginTop: '1px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{chip.label}</p>}
                </div>
                <span style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                  {/* Not sent to Jobber → the send is ON the row, so the
                      card that is waiting on the owner can't be missed. */}
                  {notSent && !readOnly && !atLocOther && onSendToJobber && (
                    <button type="button" aria-label={`Send ${displayTitle(e)} to Jobber`} data-row-send="1" disabled={busy}
                      onClick={(ev) => { ev.stopPropagation(); onSendToJobber(c.id, { engagementId: e.id }) }}
                      style={{ ...rowActionBtn(), gap: '5px', color: T.accent.fg }}>
                      <IconSend size={12} /> Send to Jobber
                    </button>
                  )}
                  {/* repeat/new — first-ever engagement chips New while
                      fresh; everything after chips Repeat (v4). */}
                  {engChip(e) && <StatusChip label={engChip(e).label} styleKey={engChip(e).styleKey} />}
                  <StatusChip label={stageDisplayLabel(e.stage)} styleKey={e.stage} />
                </span>
              </div>
            )
          })}
          {open.length === 0 && (
            <div style={{ padding: '14px', textAlign: 'center', color: T.ink.quiet, fontSize: '12px', border: T.border.dashedSoft, borderRadius: T.radius.control }}>
              No open engagements
            </div>
          )}
          {closedVisible.map(e => {
            const won = e.stage === 'Closed Won'
            // A written-off deal (writtenOff.js) is neither won nor lost:
            // its own word, its own icon, and the amount written off where
            // the value would sit — never "lost".
            const writtenOff = isWrittenOff(e)
            const money = Number(e.total_paid) > 0 ? e.total_paid : e.total_invoiced
            // Closed reason rides the row (card-restore build 1 — fetched
            // all along, never rendered); 'won' as a reason is redundant
            // beside the won/lost word, so it stays suppressed.
            const reason = writtenOff
              ? (writtenOffAmountText(e) ? `${writtenOffAmountText(e)} written off` : null)
              : e.closed_reason === 'won' ? null : closedReasonLabel(e.closed_reason)
            const note = (e.closed_note || '').trim()
            return (
              <div key={e.id} onClick={() => onOpenEngagement(e)}
                style={{ display: 'flex', flexDirection: 'column', gap: '1px', padding: '5px 12px', cursor: 'pointer', opacity: e.new_job_in_jobber ? 1 : 0.65 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                  <span style={{ color: won ? T.state.success.fg : T.ink.quiet, display: 'inline-flex', flexShrink: 0 }}>
                    {won ? <IconCheck size={12} /> : writtenOff ? <IconCash size={12} /> : <IconX size={12} />}
                  </span>
                  <span title={displayTitle(e)} style={{ flex: 1, minWidth: 0, fontSize: '11px', color: T.ink.secondary, fontVariantNumeric: T.type.tabular, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {displayTitle(e)}{Number(money) > 0 ? ` · ${fmtMoney(money)}` : ''} · {won ? 'won' : writtenOff ? 'written off' : 'lost'} {monthYear(e.closed_at) || ''}{reason ? ` · ${reason}` : ''}
                  </span>
                  {/* Reopen (resurrect) — Closed LOST only; re-derives the
                      open stage server-side. Closed Won is out of scope.
                      Composes the shared row-verb (rowActionBtn + the
                      bee-small-action release) so it sits on the same
                      20px/12px scale as the Preferences verbs — it was a
                      bespoke rect that rendered at the 16px button floor,
                      the largest control on the card. */}
                  {!won && !readOnly && (
                    <button className="bee-small-action" onClick={(ev) => reopenEngagement(e.id, ev)} disabled={busy} aria-label="Reopen engagement"
                      style={{ ...rowActionBtn(), marginLeft: 0, color: T.ink.secondary, cursor: busy ? 'default' : 'pointer' }}>
                      Reopen
                    </button>
                  )}
                </span>
                {note && (
                  <span title={note} style={{ fontSize: '11px', fontStyle: 'italic', color: T.ink.muted, paddingLeft: '20px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    “{note}”
                  </span>
                )}
                {/* Ruling 2 (2026-11-21): a person closed this card and Jobber
                    has a live job made after that. Bee Hub never reopens it on
                    its own; the Reopen beside the row is the one tap. */}
                {e.new_job_in_jobber && (
                  <span data-new-job-note="1" role="status" style={{ fontSize: '12px', fontWeight: 600, color: T.state.warning.fg, paddingLeft: '20px' }}>
                    {NEW_JOB_NOTE}{!readOnly ? ' Reopen the card if they are back.' : ''}
                  </span>
                )}
              </div>
            )
          })}
          {closed.length > closedVisible.length && (
            <button className="bee-small-action" onClick={() => setShowClosed(true)} style={{ border: 'none', background: 'transparent', padding: '2px 12px', textAlign: 'left', fontSize: T.badge.actionFont, color: T.ink.muted, cursor: 'pointer', fontFamily: 'inherit' }}>
              Show {closed.length - closedVisible.length} more closed
            </button>
          )}
        </div>
      </div>

      {/* Recent activity — client-wide quick-glance slice + composer;
          the exhaustive merged stream is the Timeline tab. */}
      <NotesStream label="Recent activity" items={stream} onPost={addNote} nowMs={nowMs} readOnly={readOnly} noteActionsFor={noteActionsFor} />
    </div>
  )

  // Overview = the two-column grid (stacks under ~700px — the media
  // query rides the body's <style> tag; inline styles can't).
  const overview = c && (
    <div className="bee-card-cols">
      {leftCol}
      {rightCol}
    </div>
  )

  // Action bar — PINNED (sticky) to the card bottom, visible from every
  // tab: Call (primary) · Log touchpoint · Open in Jobber (Send to
  // Jobber pre-link). "+ New engagement" was the fourth until 2026-09-16 —
  // see the note at the end of the row for why it went and where the
  // capability lives now.
  //
  // A loc_other lead is the exception: it isn't ours to work, only to
  // route, so Transfer is its ONLY action and every other door is a dead
  // end (same rationale as the Inbox's Needs-transfer row pill). Each
  // action gates on !atLocOther individually rather than as one wrapped
  // block — ActionRow sizes its grid from the CHILD COUNT, so a fragment
  // would collapse the normal bar to a single column.
  //
  // readOnly + loc_other leaves nothing at all, so the bar drops out
  // rather than pinning an empty bordered strip.
  const actionBar = c && !(atLocOther && readOnly) && (
    <div aria-label="Card actions" style={{
      position: 'sticky', bottom: 0, zIndex: 5, background: T.surface.raised,
      borderTop: T.border.divider,
      margin: isMobile ? '0 -16px' : '0 -24px',
      padding: isMobile ? '10px 16px calc(10px + env(safe-area-inset-bottom, 0px))' : '12px 24px',
    }}>
      {/* The reminder setter opens HERE, just above the buttons, whether it
          was the bell or the ··· menu that asked — the bar is pinned, so it
          is on screen without scrolling. */}
      <ReminderSetterPanel ctl={reminder} />
      {/* The Reminder bell is ActionRow's `trailing` action, never another
          equal column: desktop — one row, the bell at the end at its own
          width; phone — a two-column grid with the bell as the last cell
          (the three-across bar already cut labels on phones). See
          cardKit ActionRow. */}
      <div data-testid="card-action-bar">
      <ActionRow twoColumn={isMobile} trailing={<ReminderBarButton key="reminder" ctl={reminder} fill={isMobile} />}>
        {!atLocOther && telHref(c.phone) && (
          <a href={telHref(c.phone)} style={actionBtn('accent')}>
            <IconPhone size={14} /> Call
          </a>
        )}
        {!readOnly && !atLocOther && (
          <button style={actionBtn('gray')} disabled={busy} onClick={() => setTouchOpen(true)}>
            Log touchpoint
          </button>
        )}
        {!atLocOther && (jobberLinked ? (
          jobberHref ? (
            <a href={jobberHref} target="_blank" rel="noreferrer" style={actionBtn('gray')}>
              <IconExternalLink size={14} /> Open in Jobber
            </a>
          ) : (
            <span title="No Jobber record link available" style={{ ...actionBtn('gray'), color: T.ink.faint, cursor: 'default' }}>
              <IconExternalLink size={14} /> Open in Jobber
            </span>
          )
        ) : (
          !readOnly && onSendToJobber && (
            <button style={actionBtn('accent')} disabled={busy} onClick={() => onSendToJobber(c.id)}>
              <IconSend size={14} /> Send to Jobber
            </button>
          )
        ))}
        {/* Transfer — corp/admin routes a loc_other global-form lead to a
            real location. Same modal the Inbox's Needs-transfer rows open. */}
        {!readOnly && atLocOther && (
          <button style={actionBtn('accent')} disabled={busy} onClick={() => setTransferOpen(true)}>
            <IconMapPin size={14} /> Transfer
          </button>
        )}
        {/* "New engagement" WAS HERE and is gone (Kevin, 2026-09-16). Measured
            over 120 days: 125 engagements founded by hand, and they split two
            ways. 78 went on to carry real Jobber records — for those the
            button was only an early container, and Send to Jobber would have
            made one anyway. The other 47 stayed COMPLETELY empty: no request,
            no quote, no job. All 47 sit at Request and can never move, because
            there is nothing coming from Jobber to attach to them. So the
            button either duplicated Jobber's own path or produced a permanent
            empty card.

            ITS REPLACEMENT is "Start a new job" on the Engagements header
            (NewJobWizard, 2026-09-28; it replaced 2026-09-26's "New job in
            Jobber"). It can save a card to send later — Kevin's call, so the
            call gets captured before Jobber — but under two rules the old
            button never had: the card cannot be blank (the work must be
            described, enforced by the route and foundManualEngagement too),
            and an unsent card says "Not sent to Jobber" and carries Send to
            Jobber on its row. Do not put a bare "+ New engagement" back.

            ActionRow sizes its grid from the CHILD COUNT, so removing this
            takes a normal writable card from four columns to three and the
            survivors widen. loc_other is untouched — Transfer is still its
            only action. */}
      </ActionRow>
      </div>
      {newJobOpen && canStartNewJob && (
        <NewJobWizard
          client={c}
          formerAddresses={otherAddresses}
          openCount={open.length}
          onClose={() => setNewJobOpen(false)}
          onFounded={addFoundedEngagement}
          onSendToJobber={onSendToJobber}
          setToast={setToast}
          readOnly={readOnly}
        />
      )}
      {touchOpen && !readOnly && c && (
        <TouchpointModal
          personName={c.name}
          onClose={() => setTouchOpen(false)}
          onSubmit={logTouchpoint}
        />
      )}
      {transferOpen && !readOnly && c && (atLocOther || canTransferHere) && (
        <TransferLeadModal
          person={{ id: c.id, name: c.name }}
          subline={transferSubline}
          from={atLocOther ? null : { id: c.location_uuid, name: c.location_name || 'its current location' }}
          blocked={atLocOther ? null : transferBlock}
          onClose={() => setTransferOpen(false)}
          onDone={(dest) => {
            setTransferOpen(false)
            setToast({ kind: 'success', msg: `${c.name} transferred to ${dest?.name || 'location'}` })
            // The lead left this location — close the card; the route's live
            // broadcast drops it from the list it left (the unrouted queue or
            // the old location) and lands it under its new home.
            onClose()
          }}
        />
      )}
      {convertOpen && !readOnly && c && (
        <NetworkConvertSheet
          person={{ id: c.id, name: c.name }}
          locationId={c.location_uuid || null}
          onClose={() => setConvertOpen(false)}
          setToast={setToast}
          onConverted={(res) => {
            // The twin now exists — swap the menu door for the header link
            // without a refetch, and hand the CONFIRMED rows up (partner →
            // the Network's state, lead columns → people state).
            // ?. — HiveShell's onPartnerCreated defaults to null, and a null
            // prop beats a default parameter (defaults fire on undefined only).
            if (res?.partner?.id) { setNetworkTwin(res.partner); onPartnerCreated?.(res.partner) }
            if (res?.lead_patch && Object.keys(res.lead_patch).length > 0) {
              onLeadPatched?.(c.id, res.lead_patch)
            }
          }}
        />
      )}
      {/* issue 204 — Close — not interested. engagementId = this client's OPEN
          engagement if any (close that rather than found a second); else null,
          and the wizard find-or-creates (reuse_open). stopLeadDrips fires the
          lead-side drip/stage-email stop. On success re-pull the profile so the
          now-closed engagement + new status show without a reload. */}
      {closeLostOpen && !readOnly && c && (
        <CloseLostWizard
          engagementId={open[0]?.id || null}
          leadId={c.id}
          reasons={lookupOptions.closeLostReasons || []}
          isMobile={isMobile}
          stopLeadDrips
          setToast={setToast}
          onCancel={() => setCloseLostOpen(false)}
          onClosed={() => {
            setCloseLostOpen(false)
            setReloadKey(k => k + 1)
          }}
        />
      )}
    </div>
  )

  // The real Files tab (shared/FilesTab.jsx). The list is held up here so the
  // number on the tab is the length of the very list the tab shows.
  const filesTab = <FilesTab state={clientFiles} readOnly={readOnly} jobTitles={engTitleById} />

  // Quick-glance timeline volume from data already in hand (touches +
  // job notes) — the Timeline tab's own fetch stays lazy.
  const timelineCount = touches.length + jobNotes.length

  const body = c && (
    <div style={{ padding: isMobile ? '0 16px 0' : '0 24px 0', display: 'flex', flexDirection: 'column', gap: '14px' }}>
      <style>{`
        .bee-contact-link:hover { text-decoration: underline !important; text-underline-offset: 2px }
        .bee-card-cols { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 22px; align-items: start; }
        @media (max-width: 700px) { .bee-card-cols { grid-template-columns: 1fr; } }
      `}</style>

      {/* Dismissed notice — the line this card exists to carry. The Inbox
          chip only helps somebody who goes LOOKING in the Inbox; Kevin found
          Courtney Grady by opening her record, where nothing said a thing was
          wrong. It renders ONLY while the lead is actually dismissed, and it
          says four things: that she was set aside, by whom and when (shared
          wording — a name only when one was genuinely recorded), that she is
          still live, and how to undo it.
          The "still receiving emails" half is gated on the drip really being
          live: a plain dismiss never stops nurturing, but a Network MOVE sets
          paused alongside the dismissal, and promising emails that have been
          paused would be the same invented-fact this whole change is against. */}
      {(() => {
        const facts = describeDismissal(c.inbox_dismissed_at, data.touchpoints || [])
        if (!facts) return null
        const nurturing = stillNurturing(c)
        return (
          <div data-testid="card-dismissed-notice"
            style={{
              display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap',
              padding: '10px 12px', background: T.surface.sunken,
              border: T.border.thin, borderRadius: T.radius.inset,
            }}>
            <div style={{ flex: 1, minWidth: '200px' }}>
              <p data-testid="card-dismissed-line" style={{ fontSize: '12.5px', fontWeight: 500, color: T.ink.primary }}>
                {dismissalLine(facts)}
              </p>
              <p style={{ fontSize: '12px', color: T.ink.secondary, lineHeight: 1.5, marginTop: '2px' }}>
                {nurturing
                  ? 'Taken off the Inbox list only — still a live lead, and still receiving your emails.'
                  : 'Taken off the Inbox list only — still a live lead. Their emails are paused.'}
              </p>
            </div>
            {!readOnly && (
              /* .bee-small-action releases the globals.css 16px button floor,
                 which silently overrides an inline font-size. */
              <button className="bee-small-action" data-testid="card-put-back"
                onClick={putBackFromCard} disabled={puttingBack}
                style={{
                  padding: '0 14px', height: '26px', borderRadius: T.radius.pill,
                  border: T.border.control, background: 'transparent',
                  color: T.ink.secondary, cursor: puttingBack ? 'default' : 'pointer',
                  fontFamily: 'inherit', whiteSpace: 'nowrap', flexShrink: 0,
                  opacity: puttingBack ? 0.5 : 1,
                }}>
                Put back
              </button>
            )}
          </div>
        )
      })()}

      {/* Header — avatar + name + status chip; v4 subtitle: location ·
          client since Mon YYYY · Jobber ↗ (the Build-1 client link).
          Prev/next chevrons only when the opener passed an ordering. */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
        <InitialsAvatar name={c.name} bg={fam.bg} text={fam.text} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <p style={{ fontSize: '19px', fontWeight: 600, color: T.ink.primary, letterSpacing: T.type.trackTitle, display: 'flex', alignItems: 'center', gap: '8px', overflow: 'hidden' }}>
            {/* The name is EDITABLE here (Linda Dibias, North Jersey: "How
                do I update a clients name"). NameField supplies the pencil
                and the editor; the header keeps its own 19px/600 type by
                handing it down as titleStyle, so nothing about the
                masthead's scale changes. */}
            <NameField
              leadId={c.id}
              value={{ name: c.name, first_name: c.first_name, last_name: c.last_name, company: c.company }}
              onSaved={contactSaved}
              setToast={setToast}
              readOnly={readOnly}
              jobberLinked={jobberLinked}
              titleStyle={{ fontSize: '19px', fontWeight: 600, color: T.ink.primary, letterSpacing: T.type.trackTitle }}
            />
            {statusMeta && <StatusChip label={statusMeta.label} styleKey={statusMeta.styleKey} />}
          </p>
          {/* The subtitle WRAPS (Kevin, 2026-11-29): since the Mailchimp icon
              took header room it was cut to "client since …" on a phone.
              Breaks fall between the pieces; "client since Mon YYYY" never
              splits, and only a location too long for a line breaks inside. */}
          <p style={{ fontSize: '12px', color: T.ink.muted, marginTop: '2px', overflowWrap: 'anywhere' }}>
            {c.location_name ? `${c.location_name} · ` : ''}<span style={{ whiteSpace: 'nowrap' }}>client since {monthYear(c.created_at) || '—'}</span>
            {jobberHref && (
              <>
                {' · '}
                <a className="bee-contact-link" href={jobberHref} target="_blank" rel="noreferrer"
                  style={{ color: T.accent.fg, textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                  Jobber <IconExternalLink size={11} />
                </a>
              </>
            )}
            {/* The reverse of the Network's gold Client badge. /network is
                the real destination — the screen has no per-partner deep
                link, so this opens the tab rather than faking a param it
                would ignore. */}
            {networkTwin && (
              <>
                {' · '}
                <a className="bee-contact-link" data-testid="client-network-twin" href="/network"
                  style={{ color: T.accent.fg, textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                  In your Network <IconExternalLink size={11} />
                </a>
              </>
            )}
          </p>
        </div>
        {/* Assignee corner — faces only, top-right (Kevin 7/24). The
            avatar cluster IS the click-to-assign door: it opens a multi-
            select picker of this location's team writing the lead_assignees
            junction (PUT — set-based), updating in place with no reload.
            Empty → a dashed ghost disc that reads "click to assign". Gated
            on the client load so it never flashes a ghost before the
            assignees fetch settles. */}
        {/* The Mailchimp icon (Kevin, 2026-11-28; moved 2026-11-29): Mailchimp
            only — greying it never takes them out of Nurturing. Top right, as
            the Lovable design places it on the person sheet (the design has no
            full record; Kevin chose the same corner): 24px, no words, first in
            the corner tools under the close button. Shown only where Mailchimp is open. */}
        {c && mailchimpOpenFor(c.location_uuid) && (
          <span data-testid="profile-mailchimp" style={{ display: 'inline-flex', flexShrink: 0 }}>
            <MailchimpIcon readOnly={readOnly} size={24} locationId={c.location_uuid}
              person={{ id: c.id, name: c.name, email: c.email, mailchimp_choice: c.mailchimp_choice ?? null, mailchimp_status: c.mailchimp_status ?? null, marketing_opt_out: c.marketing_opt_out, marketing_unsubscribed_at: c.marketing_unsubscribed_at ?? null }}
              onChanged={({ out }) => setData(d => d ? { ...d, client: { ...d.client, mailchimp_choice: out ? 'out' : null } } : d)} />
          </span>
        )}
        {c && (
          <AssigneeCorner
            assignees={assignees}
            users={locationUsers.filter(u => !c.location_uuid || u.locationId === c.location_uuid)}
            endpoint={`/api/leads/${c.id}/assignees`}
            mode="put"
            onChange={setAssignees}
            setToast={setToast}
            readOnly={readOnly}
          />
        )}
        {siblings && siblings.length > 1 && (
          <span style={{ display: 'inline-flex', gap: '2px', flexShrink: 0 }}>
            <button aria-label="Previous client" disabled={!prevId} onClick={() => prevId && onNavigate(prevId)}
              style={{ width: '28px', height: '28px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 'none', background: 'transparent', color: prevId ? T.ink.secondary : T.ink.disabled, cursor: prevId ? 'pointer' : 'default', padding: 0 }}>
              <span style={{ display: 'inline-flex', transform: 'rotate(180deg)' }}><IconChevronRight size={16} /></span>
            </button>
            <button aria-label="Next client" disabled={!nextId} onClick={() => nextId && onNavigate(nextId)}
              style={{ width: '28px', height: '28px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 'none', background: 'transparent', color: nextId ? T.ink.secondary : T.ink.disabled, cursor: nextId ? 'pointer' : 'default', padding: 0 }}>
              <IconChevronRight size={16} />
            </button>
          </span>
        )}
        {/* Jobber-owns-deletion rule (Kevin 7/10): linked records are
            never junkable here — Jobber's *_DESTROY webhooks are their
            only deletion path. CardMenu renders nothing on empty items.
            "Add to Network" is NOT under that rule (it deletes nothing) and
            so rides on linked records too; it hides once a twin exists, and
            stays hidden while the lookup is still in flight (null) so it
            can't flash onto someone already in the Network. */}
        {/* "Report a problem with this client" is ALWAYS present (when the
            record has loaded) — it's non-mutating (like Add to Network, it
            deletes nothing), so it rides read-only surfaces too (lite_user,
            paused locations) where the write items are hidden. Everyone can
            report a problem. It also means the menu is never empty, closing the
            issue-120 dead end (a Jobber-linked, already-networked client used to
            show nothing here). It hands an ID-ONLY context up to BeeHub's
            feedback modal — no name/email/phone is stored (issue 110a); the
            client name only pre-fills the human-facing title. Mutating items
            (Add to Network / Mark as junk) stay behind the read-only gate. */}
        <CardMenu items={[
          // Reminders (2026-09-30) — in the menu AND in the action bar (Kevin
          // wants both). Not behind readOnly: a reminder is personal.
          ...(c ? [reminderMenuItem(reminder)] : []),
          ...(c ? [{ key: 'report', label: 'Report a problem with this client', onPick: () => onReportProblem({
            title: c.name ? `Problem with ${c.name}` : 'Problem with this client',
            context: {
              kind: 'client',
              lead_id: c.id,
              location_id: c.location_uuid || null,
              screen: 'Clients',
              path: `/clients/${c.id}`,
              origin: 'client_profile_menu',
            },
          }) }] : []),
          // GROUPED AND EXPLAINED, in the same words the Inbox row menu uses
          // — both spend shared/leadDispositions, so the two surfaces cannot
          // describe the same action differently. This menu has no Dismiss
          // (that is an Inbox-worklist act) and never had Snooze, so it shows
          // two of the three groups.
          //
          // The verb is "Close", imperative like every other item here. It
          // briefly read "Closed" (ce8202b) while fixing a worse label,
          // "Close — not interested", which presupposed one of the very
          // answers the wizard then asks for. The `close-lost` key,
          // CloseLostWizard and closed_reason are VOCABULARY, not copy, and
          // stay as they are.
          //
          // CLOSE AND JUNK ARE OPPOSITES IN THE DATA — Close founds a Closed
          // Lost engagement, which stays in reporting as a lost opportunity;
          // junk sets is_junk, which every loading query filters out, so it
          // leaves reporting entirely. Merging them would put website spam
          // permanently into the conversion numbers. That is why junk's
          // confirmation ends by pointing at Close.
          ...(readOnly ? [] : [
            // DISMISS, now on the card too (Kevin, 2026-09-16). It was
            // Inbox-only, which meant an owner looking at a lead from the
            // client list had to go find it in the worklist to take it off
            // the worklist. Same action, same field, same confirmation, same
            // group — all of it out of leadDispositions, so the two menus
            // cannot describe it differently.
            //
            // Not gated on jobberLinked, matching the Inbox: dismissing is a
            // hold on OUR worklist and deletes nothing, so the
            // Jobber-owns-deletion rule (which gates junk and Close) does not
            // apply to it.
            { key: 'offlist-h', heading: DISPOSITION_GROUPS[0].heading },
            { key: 'dismiss', label: DISPOSITIONS.dismiss.label,
              description: DISPOSITIONS.dismiss.description,
              testid: 'menu-dismiss',
              confirm: { prompt: confirmPrompt('dismiss', c?.name), yes: CONFIRM_YES.dismiss, no: CONFIRM_NO },
              onPick: dismissLead },
            ...(networkTwin === false
              ? [{ key: 'network-h', heading: DISPOSITION_GROUPS[1].heading },
                 { key: 'network', label: DISPOSITIONS.network.label,
                   description: DISPOSITIONS.network.description,
                   onPick: () => setConvertOpen(true) }]
              : []),
            // Same gate as junk: hidden on Jobber-linked (Jobber owns their
            // lifecycle) and, via the readOnly wrap above, on read-only
            // surfaces.
            ...(jobberLinked ? [] : [
              { key: 'finish-h', heading: DISPOSITION_GROUPS[2].heading },
              { key: 'close-lost', label: DISPOSITIONS.close.label,
                description: DISPOSITIONS.close.description,
                testid: 'menu-close',
                onPick: () => setCloseLostOpen(true) },
              { key: 'junk', label: DISPOSITIONS.junk.label,
                description: DISPOSITIONS.junk.description,
                testid: 'menu-junk',
                danger: true,
                // Arms in place rather than firing. The undo toast markJunk
                // already raises is untouched — the confirm is in ADDITION.
                confirm: { prompt: confirmPrompt('junk', c?.name), yes: CONFIRM_YES.junk, no: CONFIRM_NO },
                onPick: markJunk },
            ]),
            // Corporate only, last, under its own heading — see TRANSFER_MENU.
            ...(canTransferHere ? [
              { key: 'transfer-h', heading: TRANSFER_MENU.heading },
              { key: 'transfer', label: TRANSFER_MENU.label,
                description: transferBlock ? TRANSFER_BLOCK_COPY[transferBlock].short : TRANSFER_MENU.description,
                testid: 'menu-transfer',
                onPick: () => setTransferOpen(true) },
            ] : []),
          ]),
        ]} />
      </div>

      {/* Your reminders on this client, straight under the name — the same
          spot on every record. Nothing renders when there are none (the
          button lives in the action bar and the ··· menu, not here). A lead
          and a client are one leads row, so both hang off lead_id. When the
          card has no action bar (read-only loc_other) the setter opens here.
          Shown on read-only seats too: a reminder is personal and changes
          nothing about the client. */}
      <RecordReminderList ctl={reminder} inlineSetter={!actionBar} />

      {/* Possible duplicate — leads.possible_duplicate_of, resolved to names by
          the profile route. Shown wherever the card opens (Inbox, client list,
          deep link): taking a copy off the Inbox only hid it from the Inbox. */}
      <DuplicateNotice items={c?.duplicate_of} onOpen={onOpenClient} />

      {/* Metric band — full-bleed money row (v4): Collected / Invoiced /
          Owing / Last touch. Owing spans ALL engagements incl. closed
          (route aggregate — the closed-debt drift fix); accent when owed. */}
      <MetricBand bleed={isMobile ? 16 : 24} cells={[
        { label: 'Collected', value: (agg?.lifetime_paid || 0) > 0 ? fmtMoney(agg.lifetime_paid) : null },
        { label: 'Invoiced', value: (agg?.invoiced || 0) > 0 ? fmtMoney(agg.invoiced) : null },
        { label: 'Owing', value: (agg?.owing || 0) > 0 ? fmtMoney(agg.owing) : null, color: T.accent.fg },
        { label: 'Last touch', value: lastTouchTs ? vitalsAge(lastTouchTs, nowMs) : null },
      ]} />

      <CardTabs
        tabs={[
          { key: 'overview', label: 'Overview' },
          { key: 'timeline', label: 'Timeline', count: timelineCount },
          { key: 'files', label: 'Files', count: clientFiles.count },
        ]}
        active={tab}
        onChange={setTab}
      />

      <div style={{ paddingBottom: '10px' }}>
        {tab === 'overview' && overview}
        {tab === 'timeline' && (
          <Timeline
            leadId={c.id}
            locationUuid={c.location_uuid}
            setToast={setToast}
            onLeadPatched={onLeadPatched}
            readOnly={readOnly}
          />
        )}
        {tab === 'files' && filesTab}
      </div>

      {actionBar}
    </div>
  )

  const loading = !data && !loadErr && (
    <BeeLoader size="screen" label="Gathering this client…" />
  )
  const errBlock = loadErr && (
    <p style={{ margin: '0 24px 24px', fontSize: '12px', color: T.state.danger.fg, background: T.state.danger.soft, padding: '8px 12px', borderRadius: T.radius.control }}>
      Couldn’t load client: {loadErr}
    </p>
  )

  return <OverlayShell isMobile={isMobile} onClose={onClose} maxWidth={840}>{loading}{errBlock}{body}</OverlayShell>
}

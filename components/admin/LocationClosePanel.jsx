// components/admin/LocationClosePanel.jsx
// ─────────────────────────────────────────────────────────────
// Closing a location — Admin → a location's detail sheet. THREE STEPS
// (FL-282, Kevin 8 Dec 2026; lib/location-close):
//
//   1. Close location — starts the review. Nothing else changes: drips keep
//      sending, the owner keeps their login, zips keep routing. super_admin.
//   2. The review — the people whose open cards are all requests or
//      estimates, each with a suggested location from their zip. Tick a
//      batch, send it to one location, or mark it closed. super_admin and
//      corporate (UI role 'corporate' = db role 'admin').
//   3. Finish closing — dry run first, then the typed name. super_admin.
//
// The routes refuse anyone else on their own (app/api/admin/locations/[id]/
// close and ./close-review); this panel only decides what to show.
// ─────────────────────────────────────────────────────────────
'use client'

import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { T } from '@/components/hive/shared/tokens'
import { SECTION_LABEL } from '@/components/ui/tokens'
import { zipStyles } from './zips/zipParts'

const { card, input, btn, muted } = zipStyles
const dangerBtn = { ...btn, background: T.state.danger.fg, color: '#fff', border: 'none', fontWeight: 600 }
const primaryBtn = { ...btn, background: T.ink.primary, color: '#fff', border: 'none', fontWeight: 600 }
// A button that can't be pressed should look it.
const off = (style, disabled) => (disabled ? { ...style, opacity: 0.45, cursor: 'not-allowed' } : style)
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const REVIEWERS = ['super_admin', 'corporate', 'admin']
const n = (x) => (typeof x === 'number' ? x.toLocaleString() : '0')
const day = (iso) => { try { return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) } catch { return iso } }

async function call(path, method = 'GET', body) {
  const res = await fetch(path, {
    method,
    credentials: 'include',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const j = await res.json().catch(() => ({}))
  return { ok: res.ok, status: res.status, body: j }
}

// What the suggestion says, in one short line.
export function suggestionLine(s) {
  if (!s) return 'No suggestion'
  if (s.kind === 'no_zip') return 'No zip — pick by hand'
  if (s.kind === 'unreadable_zip') return 'Zip unreadable — pick by hand'
  if (s.kind === 'unknown_zip') return `Zip ${s.zip} not on the map — pick by hand`
  if (!s.options?.length) return 'No location nearby takes leads'
  const lit = s.options.find((o) => o.highlighted)
  if (lit) return `Suggested: ${lit.label}`
  if (s.noHighlightReason === 'too_far') return `Nearest: ${s.options[0].label} (over 75 mi)`
  return `Close call: ${s.options.slice(0, 2).map((o) => o.label).join(' or ')}`
}

function FinishCounts({ plan }) {
  const c = plan.counts
  const f = plan.facts
  return (
    <div data-testid="close-plan" style={{ fontSize: '12.5px', color: T.ink.primary, display: 'grid', gap: '3px', marginTop: '8px' }}>
      <div>Nobody is moved. <b>{n(f.people_staying)}</b> people stay with this location as its history.</div>
      {f.review_list_left > 0 && (
        <div style={{ color: T.state.danger.fg }}>{n(f.review_list_left)} still have an open request or estimate that nobody moved or closed. They stay too, and go quiet.</div>
      )}
      <div>Automatic emails stopped: <b>{n(c.drips_stopped)}</b> drips, <b>{n(c.stage_emails_cancelled)}</b> scheduled</div>
      <div>Zips released (new leads from them go to Other): <b>{n(c.zips_released)}</b></div>
      <div>People switched off: <b>{n(c.users_disabled)}</b> (none deleted) · invites expired: {n(c.invites_expired)}</div>
      <div>Seats ended: <b>{n(c.seats_ended)}</b> of {n(f.seats_kept_total)} (all kept) · billing records kept: {n(f.billing_invoices_kept)}</div>
      <div>Stripe subscription: {f.stripe_subscription_id ? `${f.stripe_subscription_id} — cancelled now, no refund` : 'none'}</div>
      <div>Jobber + Slack: disconnected</div>
      <div>Mailchimp: {f.mailchimp_access ? 'Bee Hub’s access removed (the audience stays with the owner)' : 'not connected'}</div>
    </div>
  )
}

function ReviewList({ base, data, reload, locName }) {
  const [targets, setTargets] = useState([])
  const [ticked, setTicked] = useState(() => new Set())
  const [dest, setDest] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    let live = true
    call('/api/locations/transfer-targets').then((r) => { if (live && r.ok) setTargets((r.body.targets || []).filter((t) => t.id !== data.location.id)) })
    return () => { live = false }
  }, [data.location.id])

  const people = data.people || []
  const destName = targets.find((t) => t.id === dest)?.name || ''
  const destSlug = targets.find((t) => t.id === dest)?.slug || ''
  const suggestedFor = useMemo(() => people.filter((p) => p.suggestion?.highlight && p.suggestion.highlight === destSlug).map((p) => p.id), [people, destSlug])
  const toggle = (id) => setTicked((s) => { const x = new Set(s); x.has(id) ? x.delete(id) : x.add(id); return x })
  const allTicked = people.length > 0 && people.every((p) => ticked.has(p.id))

  const send = async (action) => {
    setBusy(true); setError(null); setResult(null)
    try {
      const body = { action, lead_ids: Array.from(ticked), ...(action === 'move' ? { destination_id: dest } : {}) }
      const r = await call(`${base}/close-review`, 'POST', body)
      if (!r.ok) setError(r.body?.detail || r.body?.error || `failed (${r.status})`)
      else { setResult({ ...r.body, destName }); setTicked(new Set()); await reload() }
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }

  return (
    <div data-testid="close-review" style={{ marginTop: '12px' }}>
      <div style={{ fontWeight: 600, fontSize: '13px' }}>
        {people.length === 0 ? 'Nobody left to review.' : `${n(people.length)} ${people.length === 1 ? 'person has' : 'people have'} an open request or estimate`}
      </div>
      <div style={{ ...muted, marginTop: '2px' }}>
        {n(data.live_job_people)} with a live job stay with {locName}{data.live_job_with_request_or_estimate ? ` (${n(data.live_job_with_request_or_estimate)} of them also have a request or estimate out)` : ''}. Everyone else stays as history.
      </div>
      {data.suggestion_error && <div role="alert" style={{ ...muted, color: T.state.danger.fg, marginTop: '4px' }}>Suggestions couldn’t load: {data.suggestion_error}</div>}

      {people.length > 0 && (
        <>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', marginTop: '10px' }}>
            <select aria-label="Send to" style={{ ...input, flex: '1 1 180px', minWidth: 0 }} value={dest} onChange={(e) => setDest(e.target.value)}>
              <option value="">Send to…</option>
              {targets.map((t) => <option key={t.id} value={t.id}>{t.name}{t.lifecycle_status !== 'active' ? ` (${t.lifecycle_status || 'not live'})` : ''}</option>)}
            </select>
            {dest && suggestedFor.length > 0 && (
              <button style={btn} disabled={busy} onClick={() => setTicked(new Set(suggestedFor))}>Tick the {n(suggestedFor.length)} suggested for {destName}</button>
            )}
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '8px' }}>
            <button style={off(primaryBtn, busy || !dest || ticked.size === 0)} disabled={busy || !dest || ticked.size === 0} onClick={() => send('move')}>
              {busy ? 'Working…' : !dest ? 'Pick where to send them' : ticked.size === 0 ? `Tick people to send to ${destName}` : `Send ${n(ticked.size)} to ${destName}`}
            </button>
            <button style={off(btn, busy || ticked.size === 0)} disabled={busy || ticked.size === 0} onClick={() => send('close')}>{ticked.size === 0 ? 'Mark closed' : `Mark ${n(ticked.size)} closed`}</button>
          </div>

          <div style={{ marginTop: '10px', borderTop: `1px solid ${T.ink.disabled}`, maxHeight: '420px', overflowY: 'auto' }}>
            <label style={{ display: 'flex', gap: '8px', alignItems: 'center', padding: '6px 0', fontSize: '12px', color: T.ink.secondary }}>
              <input type="checkbox" checked={allTicked} onChange={() => setTicked(allTicked ? new Set() : new Set(people.map((p) => p.id)))} />
              Tick all
            </label>
            {people.map((p) => (
              <label key={p.id} data-testid="review-row" style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', padding: '7px 0', borderTop: `1px solid ${T.ink.disabled}`, cursor: 'pointer' }}>
                <input type="checkbox" checked={ticked.has(p.id)} onChange={() => toggle(p.id)} style={{ marginTop: '3px' }} />
                <span style={{ minWidth: 0, flex: 1 }}>
                  <span style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: T.ink.primary, overflowWrap: 'anywhere' }}>{p.name || 'No name'}</span>
                  <span style={{ display: 'block', fontSize: '12px', color: T.ink.secondary, overflowWrap: 'anywhere' }}>
                    {p.cards.map((c) => c.stage).join(' + ')}{[p.city, p.zip].filter(Boolean).length ? ` · ${[p.city, p.zip].filter(Boolean).join(' ')}` : ''}
                  </span>
                  <span style={{ display: 'block', fontSize: '12px', color: p.suggestion?.highlight ? T.ink.primary : T.ink.secondary }}>{suggestionLine(p.suggestion)}</span>
                </span>
              </label>
            ))}
          </div>
        </>
      )}

      {result && (
        <div role="status" data-testid="batch-result" style={{ marginTop: '10px', fontSize: '12.5px', color: T.ink.primary, display: 'grid', gap: '3px' }}>
          <div>
            {result.action === 'move'
              ? `Moved ${n(result.done?.length)} to ${result.destName}.`
              : `Closed ${n(result.done?.length)}.`}
            {result.action === 'move' && result.email && (
              result.email.sent ? ` Emailed ${n(result.email.recipientCount)} at ${result.destName}.`
                : result.email.muted ? ` No email: ${result.destName} has its notifications switched off.`
                  : ` The email to ${result.destName} did not go: ${result.email.error || 'nobody to send it to'}.`
            )}
          </div>
          {(result.skipped || []).map((s) => (
            <div key={s.id} data-testid="skipped-row" style={{ color: T.state.danger.fg }}>{s.name || 'No name'} — {s.words}</div>
          ))}
          {(result.warnings || []).length > 0 && <div style={muted}>Needs a look: {result.warnings.join('; ')}</div>}
        </div>
      )}
      {error && <div role="alert" style={{ marginTop: '8px', fontSize: '12.5px', color: T.state.danger.fg }}>{error}</div>}
    </div>
  )
}

export default function LocationClosePanel({ locationId, role, onLifecycleChange }) {
  const [data, setData] = useState(null)
  const [plan, setPlan] = useState(null)
  const [reopenPlan, setReopenPlan] = useState(null)
  const [confirmStart, setConfirmStart] = useState(false)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null)
  const [error, setError] = useState(null)

  const allowed = REVIEWERS.includes(role) && locationId && UUID_RE.test(locationId)
  const isSuper = role === 'super_admin'
  const base = `/api/admin/locations/${encodeURIComponent(locationId || '')}`

  const reload = useCallback(async () => {
    const r = await call(`${base}/close-review`)
    if (r.ok) setData(r.body)
    else setError(r.body?.detail || r.body?.error || `failed (${r.status})`)
  }, [base])
  useEffect(() => { if (allowed) reload() }, [allowed, reload])

  if (!allowed) return null

  const run = async (path, body, onOk) => {
    setBusy(true); setError(null); setMessage(null)
    try {
      const r = await call(path, 'POST', body)
      if (!r.ok) setError(r.body?.detail || r.body?.error || `failed (${r.status})`)
      await onOk(r.body, r.ok)
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }

  const loc = data?.location
  const closed = loc?.lifecycle_status === 'closed'
  const reviewing = !!data?.review_open
  const name = loc?.name || ''
  const typedOk = name && typed.trim().toLowerCase() === name.trim().toLowerCase()

  const start = () => run(`${base}/close`, { mode: 'start_review' }, async (_b, ok) => { if (ok) { setConfirmStart(false); await reload() } })
  const stop = () => run(`${base}/close`, { mode: 'stop_review' }, async (_b, ok) => { if (ok) { setMessage('Review stopped. Anyone already moved stays where they went.'); await reload() } })
  const finishDryRun = () => run(`${base}/close`, { mode: 'dry_run' }, async (b) => { setPlan(b.plan || null); setTyped('') })
  const finish = () => run(`${base}/close`, { mode: 'finish', confirm_name: typed }, async (b) => {
    if (b.done) {
      setMessage(`${name} is closed. ${n(b.done.zips_released)} zips released, ${n(b.done.users_disabled)} people switched off. Nobody was moved.` +
        (b.warnings?.length ? ` Needs a look: ${b.warnings.join('; ')}` : ''))
      setPlan(null)
      onLifecycleChange && onLifecycleChange('closed')
      await reload()
    } else if (b.plan) setPlan(b.plan)
  })
  const reopenDryRun = () => run(`${base}/reopen`, { mode: 'dry_run' }, async (b) => { setReopenPlan(b.plan || null); setTyped('') })
  const reopen = () => run(`${base}/reopen`, { mode: 'reopen', confirm_name: typed }, async (b) => {
    if (b.mode === 'reopen' && typeof b.users_reenabled === 'number') {
      setMessage(`Reopened. ${n(b.users_reenabled)} people switched back on. Zips, Jobber, Slack, Mailchimp and billing are not restored.`)
      onLifecycleChange && onLifecycleChange(reopenPlan?.restore_status || 'active')
      setReopenPlan(null)
      await reload()
    }
  })

  return (
    <div data-testid="location-close" style={card}>
      <div style={SECTION_LABEL}>Close this location</div>

      {!data && !error && <div style={{ ...muted, marginTop: '6px' }}>Loading…</div>}

      {data && !closed && !reviewing && (
        <>
          <div style={{ ...muted, marginTop: '4px' }}>
            For a franchise that is shutting down. Close location starts a review of its open requests and estimates; nothing else changes until Finish closing.
          </div>
          {isSuper && !confirmStart && (
            <div style={{ display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' }}>
              <button style={btn} disabled={busy} onClick={() => setConfirmStart(true)}>Close location</button>
            </div>
          )}
          {isSuper && confirmStart && (
            <div style={{ marginTop: '10px', fontSize: '12.5px' }}>
              <div>This starts the review of {name}. Nothing else changes: its drips keep sending, its owner keeps their login, its zips keep routing, Jobber and Slack stay connected.</div>
              <div style={{ display: 'flex', gap: '8px', marginTop: '8px', flexWrap: 'wrap' }}>
                <button style={primaryBtn} disabled={busy} onClick={start}>{busy ? 'Starting…' : 'Start the review'}</button>
                <button style={btn} disabled={busy} onClick={() => setConfirmStart(false)}>Cancel</button>
              </div>
            </div>
          )}
        </>
      )}

      {data && reviewing && (
        <>
          <div style={{ marginTop: '6px', fontSize: '12.5px', color: T.ink.primary }}>
            Review started {day(data.review_started_at)}. Nothing has changed for {name} yet: its owner can still work their leads.
          </div>
          <ReviewList base={base} data={data} reload={reload} locName={name} />

          {isSuper && !plan && (
            <div style={{ display: 'flex', gap: '8px', marginTop: '14px', flexWrap: 'wrap' }}>
              <button style={btn} disabled={busy} onClick={finishDryRun}>{busy ? 'Checking…' : 'Finish closing…'}</button>
              <button style={btn} disabled={busy} onClick={stop}>Stop the review</button>
            </div>
          )}
          {isSuper && plan && (
            <div style={{ marginTop: '14px' }}>
              <div style={{ fontWeight: 600, fontSize: '13px' }}>If you finish closing {plan.location.name}:</div>
              <FinishCounts plan={plan} />
              {plan.blockers.length > 0 ? (
                <div role="alert" style={{ color: T.state.danger.fg, fontSize: '12.5px', marginTop: '8px' }}>Can’t finish yet: {plan.blockers.join(' ')}</div>
              ) : (
                <div style={{ display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
                  <input style={{ ...input, flex: '1 1 180px', minWidth: 0 }} placeholder={`Type “${plan.location.name}” to confirm`} value={typed} onChange={(e) => setTyped(e.target.value)} />
                  <button style={off(dangerBtn, busy || !typedOk)} disabled={busy || !typedOk} onClick={finish}>{busy ? 'Finishing…' : 'Finish closing'}</button>
                </div>
              )}
              <button style={{ ...btn, marginTop: '8px' }} disabled={busy} onClick={() => setPlan(null)}>Cancel</button>
            </div>
          )}
        </>
      )}

      {data && closed && (
        <>
          <div style={{ ...muted, marginTop: '4px' }}>{name} is closed. Its people stay here as history.</div>
          {isSuper && !reopenPlan && (
            <div style={{ display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' }}>
              <button style={btn} disabled={busy} onClick={reopenDryRun}>Reopen…</button>
            </div>
          )}
          {isSuper && reopenPlan && (
            <div style={{ marginTop: '10px', fontSize: '12.5px' }}>
              <div>Reopening {reopenPlan.location.name} would set it back to <b>{reopenPlan.restore_status}</b> and switch <b>{n(reopenPlan.users_reenabled)}</b> people back on.</div>
              <div style={muted}>It would not re-add its {n(reopenPlan.released_zips.length)} zips, reconnect Jobber, Slack or Mailchimp, restart billing, or bring back anyone moved in the review.</div>
              {reopenPlan.blockers.length > 0 ? (
                <div role="alert" style={{ color: T.state.danger.fg, marginTop: '8px' }}>{reopenPlan.blockers.join(' ')}</div>
              ) : (
                <div style={{ display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' }}>
                  <input style={{ ...input, flex: '1 1 180px', minWidth: 0 }} placeholder={`Type “${reopenPlan.location.name}” to confirm`} value={typed} onChange={(e) => setTyped(e.target.value)} />
                  <button style={off(btn, busy || !typedOk)} disabled={busy || !typedOk} onClick={reopen}>Reopen location</button>
                </div>
              )}
              <button style={{ ...btn, marginTop: '8px' }} disabled={busy} onClick={() => setReopenPlan(null)}>Cancel</button>
            </div>
          )}
        </>
      )}

      {message && <div role="status" style={{ marginTop: '8px', fontSize: '12.5px', color: T.ink.primary }}>{message}</div>}
      {error && <div role="alert" style={{ marginTop: '8px', fontSize: '12.5px', color: T.state.danger.fg }}>{error}</div>}
    </div>
  )
}

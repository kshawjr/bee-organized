// components/network/NurtureSheet.jsx
// ─────────────────────────────────────────────────────────────
// WHAT OPENS WHEN A NURTURING ROW IS TAPPED (Network & Nurture redesign,
// slice 7; actions slice 8). It reads GET /api/network/nurturing/<id>.
// WHAT IT CAN DO (slice 8), and nothing else:
//   · OPEN THE FULL CLIENT RECORD: hands the id to the host, which opens it
//     the way a reminder does (/clients/<id>). No write.
//   · TAGS: add one from the Clients tag groups, or take one off. It goes
//     through the same server route as the bulk tag, with one person
//     selected, so the same rules apply.
//   · A FOLLOW-UP: a reminder, the same row the Reminders page shows
//     (POST /api/network/nurturing/<id>/follow-up).
// Someone who said no to marketing gets none of these but the record link:
// the controls are off, and the server refuses anyway. Nothing sends email.
//
// A NURTURING PERSON IS A LEAD, NOT A PARTNER. The design opens Nurturing
// rows in the same contact sheet as Network. That sheet (ContactSheet.jsx)
// was built for `partners`: types, partner level, partner stage, partner
// touchpoint kinds, Network tag groups, and it saves to the partners table.
// A lead has none of those, and has its own things instead: a request and
// what they asked for, assessments, quotes, jobs, engagements and how they
// closed, marketing consent, client tags. So a lead gets its own view, in
// the same look (the same sheet frame and colours), showing a lead's fields.
// Nothing partner-only is drawn here, and nothing here writes to `leads`.
//
// The first thing it shows is WHY this person is Nurturing, line by line,
// from the rule itself (lib/network/nurturing.ts): added when, never a job,
// and when their last assessment or quote was. Kevin can lower the 90 days,
// and this line follows.
//
// It is a WINDOW: it closes by its own ✕ or Escape, never by a click
// outside it (lib/beta-no-outside-close.test.tsx lists it with the windows).
// ─────────────────────────────────────────────────────────────
'use client'

import React, { useEffect, useRef, useState } from 'react'
import { T, NET, FONT, FONT_STYLESHEET_HREF } from '@/components/design/tokens'
import { closedReasonLabel } from '@/components/hive/shared/engagementStatus'
import { quickDates, todayYmd, fixedDateLabel, REMINDER_NOTE_MAX } from '@/lib/reminders'
import MailchimpIcon from '@/components/hive/shared/MailchimpIcon'

const CSS = `
[data-nurture-sheet]{position:fixed;inset:0;z-index:400;display:flex;justify-content:flex-end;background:color-mix(in oklab,${T.primary} 30%,transparent);font-family:${FONT.ui};color:${T.foreground};animation:nu-fade 240ms ease-out both}
[data-nurture-sheet] *{box-sizing:border-box}
[data-nurture-sheet] button{font-family:inherit;cursor:pointer;border:0;background:none;color:inherit;font-size:inherit;text-align:inherit;padding:0}
[data-nurture-sheet] :is(button,a):focus-visible{outline:2px solid ${NET.partner};outline-offset:2px}
[data-nurture-sheet] .nu-sheet{height:100%;width:100%;max-width:576px;overflow-y:auto;overscroll-behavior-y:contain;background:${T.background};box-shadow:0 24px 60px -20px rgba(26,48,44,.35);animation:nu-in 440ms cubic-bezier(.22,1,.36,1) both;padding-bottom:env(safe-area-inset-bottom,0px);outline:none}
@keyframes nu-fade{from{opacity:0}}
@keyframes nu-in{from{transform:translateX(24px);opacity:0}}
[data-nurture-sheet] .nu-top{position:sticky;top:0;z-index:3;display:flex;align-items:center;justify-content:space-between;min-height:52px;padding:4px 24px;background:${T.card}}
[data-nurture-sheet] .nu-eyebrow{font-size:11.2px!important;font-weight:700;text-transform:uppercase;color:${T.mutedFg};margin:0}
[data-nurture-sheet] .nu-tools{display:flex;align-items:center;gap:2px}
[data-nurture-sheet] .nu-close{display:grid;place-items:center;width:44px;height:44px;margin-right:-10px;border-radius:10px;color:${T.mutedFg}}
[data-nurture-sheet] .nu-close:hover{background:${T.muted};color:${T.primary}}
[data-nurture-sheet] .nu-mast{background:${T.card};border-bottom:1px solid ${T.border};padding:8px 24px 20px}
[data-nurture-sheet] .nu-identity{display:flex;align-items:flex-start;gap:14px}
[data-nurture-sheet] .nu-avatar{display:flex;flex-shrink:0;align-items:center;justify-content:center;width:56px;height:56px;border-radius:999px;background:${NET.nurtureSoft};color:${T.primary};font-size:16px;font-weight:700}
[data-nurture-sheet] h2{font-family:${FONT.heading};font-size:24px;font-weight:500;line-height:1.25;color:${T.primary};margin:0;overflow-wrap:anywhere}
[data-nurture-sheet] .nu-sub{margin:4px 0 0;font-size:13px;color:${T.mutedFg};overflow-wrap:anywhere}
[data-nurture-sheet] .nu-pills{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
[data-nurture-sheet] .nu-pill{display:inline-flex;align-items:center;gap:6px;padding:2px 10px;border-radius:999px;border:1px solid;font-size:11.5px;font-weight:700;white-space:nowrap}
[data-nurture-sheet] .nu-pill[data-tone="nurture"]{color:${T.primary};background:${NET.nurtureSoft};border-color:color-mix(in oklab,${NET.nurture} 45%,transparent)}
[data-nurture-sheet] .nu-pill[data-tone="warn"]{color:${T.foreground};background:${NET.warnSoft};border-color:${NET.warn}}
[data-nurture-sheet] .nu-pill[data-tone="quiet"]{color:${T.mutedFg};background:${T.muted};border-color:${T.border}}
[data-nurture-sheet] .nu-body{display:flex;flex-direction:column;gap:16px;padding:20px 24px 32px}
[data-nurture-sheet] section{background:${T.card};border:1px solid ${T.border};border-radius:14px;padding:16px}
[data-nurture-sheet] h3{font-family:${FONT.heading};font-size:15px;font-weight:700;color:${T.primary};margin:0 0 10px}
[data-nurture-sheet] dl{display:grid;grid-template-columns:minmax(96px,max-content) 1fr;gap:8px 16px;margin:0;font-size:14px}
[data-nurture-sheet] dt{color:${T.mutedFg};font-size:13px}
[data-nurture-sheet] dd{margin:0;min-width:0;overflow-wrap:anywhere;color:${T.foreground}}
[data-nurture-sheet] dd a{color:${T.primary};font-weight:700;text-decoration:none}
[data-nurture-sheet] .nu-why{list-style:none;margin:0;padding:0;display:grid;gap:8px;font-size:14px}
[data-nurture-sheet] .nu-why li{display:flex;gap:10px;align-items:flex-start;line-height:1.45}
[data-nurture-sheet] .nu-why i{flex-shrink:0;width:8px;height:8px;margin-top:6px;border-radius:999px;background:${NET.nurture}}
[data-nurture-sheet] .nu-list{list-style:none;margin:0;padding:0;font-size:13.5px}
[data-nurture-sheet] .nu-list li{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-top:1px solid ${T.border}}
[data-nurture-sheet] .nu-list li:first-child{border-top:0;padding-top:0}
[data-nurture-sheet] .nu-list b{font-weight:700;color:${T.primary}}
[data-nurture-sheet] .nu-list span{color:${T.mutedFg};text-align:right;white-space:nowrap}
[data-nurture-sheet] .nu-list s{color:${T.mutedFg}}
[data-nurture-sheet] .nu-quiet{font-size:13px;color:${T.mutedFg};margin:0;line-height:1.5}
[data-nurture-sheet] .nu-chips{display:flex;flex-wrap:wrap;gap:6px}
[data-nurture-sheet] .nu-chip{padding:1px 8px;border-radius:999px;font-size:12px;line-height:18px;font-weight:700;border:1px solid ${T.border};background:${T.muted};color:${T.primary}}
[data-nurture-sheet] .nu-note{white-space:pre-wrap;font-size:14px;line-height:1.5;margin:0}
[data-nurture-sheet] .nu-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:44px;padding:0 14px;border-radius:10px;border:1px solid ${T.input};background:${T.card};color:${T.primary};font-size:14px!important;font-weight:700;cursor:pointer}
[data-nurture-sheet] .nu-btn[data-primary]{background:${T.primary};border-color:${T.primary};color:${T.primaryFg}}
[data-nurture-sheet] .nu-btn:disabled{opacity:.45;cursor:not-allowed}
[data-nurture-sheet] .nu-btn[aria-pressed="true"]{border-color:${T.primary};background:color-mix(in oklab,${T.primary} 10%,${T.card})}
[data-nurture-sheet] .nu-open{margin-top:14px;width:100%}
[data-nurture-sheet] .nu-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:10px}
[data-nurture-sheet] .nu-input{min-height:44px;border-radius:8px;border:1px solid ${T.input};background:${T.card};padding:0 10px;font-family:inherit;font-size:14px!important;color:${T.foreground};min-width:0}
[data-nurture-sheet] select.nu-input{flex:1 1 180px}
[data-nurture-sheet] textarea.nu-input{width:100%;min-height:72px;padding:8px 10px;resize:vertical}
[data-nurture-sheet] .nu-chip button{margin-left:4px;padding:0 2px;font-size:13px;line-height:1;color:${T.mutedFg};cursor:pointer}
[data-nurture-sheet] .nu-chip button:hover{color:${T.primary}}
[data-nurture-sheet] .nu-msg{margin:8px 0 0;font-size:13px}
[data-nurture-sheet] .nu-msg[data-tone="bad"]{color:${NET.warn}}
[data-nurture-sheet] .nu-msg[data-tone="good"]{color:${T.primary};font-weight:700}
[data-nurture-sheet] .nu-nomkt{margin:0 0 4px;padding:10px 12px;border-radius:10px;background:${T.muted};font-size:13px;line-height:1.5;color:${T.foreground}}
@media (max-width:600px){ [data-nurture-sheet] .nu-top{padding:4px 16px} [data-nurture-sheet] .nu-mast{padding:8px 16px 16px} [data-nurture-sheet] .nu-body{padding:16px 16px 28px} [data-nurture-sheet] dl{grid-template-columns:1fr;gap:2px} [data-nurture-sheet] dd{margin-bottom:8px} }
@media (prefers-reduced-motion:reduce){[data-nurture-sheet] *{animation:none!important}}
`

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export function dayLabel(iso) {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`
}
const daysAgo = (iso, nowMs) => Math.floor((nowMs - new Date(iso).getTime()) / 86400000)
const money = (n) => (n == null || n === '' ? null : `$${Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 })}`)
// Letters only, so a name like "J. (Jim) Ray" gives JJ, never "J(".
export const initials = (name) => String(name || '?').split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?'

const WHY_NOT = {
  excluded_location: 'in the transfer queue',
  archived: 'in the Recycle Bin',
  junk: 'marked junk',
  duplicate: 'closed as a duplicate or junk lead',
  in_inbox: 'still in the Inbox',
  open_card: 'has an open card on the board',
  active_job: 'has a job under way',
  quote_out: 'has a quote waiting for an answer',
  assessment_booked: 'has an assessment booked',
}

const IconX = () => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>

/**
 * props:
 *   personId    the lead's id
 *   onClose     () => void
 *   fetchImpl   tests hand in a fake fetch
 *   nowMs       tests pin the clock
 */
export default function NurtureSheet({ personId, onClose, fetchImpl = null, nowMs = Date.now(), tags = [], locationId = null, onOpenClient = null }) {
  const [data, setData] = useState(null)
  const [problem, setProblem] = useState(null)
  const sheet = useRef(null)
  const [reloads, setReloads] = useState(0)
  const [addTag, setAddTag] = useState('')
  const [tagBusy, setTagBusy] = useState(false)
  const [tagMsg, setTagMsg] = useState(null)
  const [due, setDue] = useState('')
  const [note, setNote] = useState('')
  const [fuBusy, setFuBusy] = useState(false)
  const [fuMsg, setFuMsg] = useState(null)
  const doFetch = (...a) => (fetchImpl || fetch)(...a)

  // One person's tag, through the SAME route as a bulk tag (a selection of one).
  const changeTag = async (action, tagId, label) => {
    if (tagBusy || !locationId) return
    setTagBusy(true); setTagMsg(null)
    const body = { location_id: locationId, action, tag_id: tagId, selection: { ids: [personId] } }
    try {
      const dry = await doFetch('/api/network/nurturing/bulk', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, dry_run: true }) })
      const dj = await dry.json().catch(() => ({}))
      if (!dry.ok) { setTagMsg({ tone: 'bad', words: `That didn’t save (${dj?.error || dry.status}). Nothing was changed.` }); return }
      if (dj.change !== 1) { setTagMsg({ tone: 'bad', words: dj.leftOut?.[0] || 'Nothing to change.' }); return }
      const res = await doFetch('/api/network/nurturing/bulk', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, confirmed: true, expected: 1 }) })
      const j = await res.json().catch(() => ({}))
      if (!res.ok || !j?.ok) { setTagMsg({ tone: 'bad', words: j?.words || `That didn’t save (${j?.error || res.status}). Nothing was changed.` }); return }
      setTagMsg({ tone: 'good', words: action === 'tag_add' ? `Added “${label}”.` : `Took “${label}” off.` })
      setAddTag(''); setReloads((x) => x + 1)
    } catch { setTagMsg({ tone: 'bad', words: 'No connection. Nothing was changed.' }) }
    finally { setTagBusy(false) }
  }

  const saveFollowUp = async () => {
    if (fuBusy || !due || !note.trim()) return
    setFuBusy(true); setFuMsg(null)
    try {
      const res = await doFetch(`/api/network/nurturing/${personId}/follow-up`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ due_on: due, note: note.trim() }) })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) { setFuMsg({ tone: 'bad', words: j?.error === 'said_no_to_marketing' ? 'They said no to marketing, so no follow-up can be set here.' : `That didn’t save (${j?.error || res.status}). Your note is still here.` }); return }
      setFuMsg({ tone: 'good', words: `Follow-up set for ${fixedDateLabel(due)}. It’s on your Reminders page.` })
      setDue(''); setNote(''); setReloads((x) => x + 1)
    } catch { setFuMsg({ tone: 'bad', words: 'No connection. Your note is still here.' }) }
    finally { setFuBusy(false) }
  }

  useEffect(() => {
    let live = true
    setData(null); setProblem(null)
    ;(async () => {
      try {
        const res = await (fetchImpl || fetch)(`/api/network/nurturing/${personId}`)
        const json = await res.json().catch(() => ({}))
        if (!live) return
        if (!res.ok) { setProblem(json?.error || `error ${res.status}`); return }
        setData(json)
      } catch (e) { if (live) setProblem('no connection') }
    })()
    return () => { live = false }
  }, [personId, fetchImpl, reloads])

  useEffect(() => { sheet.current?.focus() }, [])
  // Escape closes, as every Network window does, but never over a typed
  // follow-up note or while something is saving. A click outside never closes it.
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !note.trim() && !fuBusy && !tagBusy) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, note, fuBusy, tagBusy])

  const p = data?.person
  const v = data?.verdict

  return (
    <div data-nurture-sheet>
      <link rel="stylesheet" href={FONT_STYLESHEET_HREF} />
      <style>{CSS}</style>
      <aside ref={sheet} className="nu-sheet" role="dialog" aria-modal="true" aria-label={p ? `Nurturing details for ${p.name}` : 'Nurturing details'} tabIndex={-1} data-nurture-person={personId}>
        <div className="nu-top">
          <p className="nu-eyebrow">Nurturing client{p?.locationName ? ` · ${p.locationName}` : ''}</p>
          <div className="nu-tools">
            {/* The Mailchimp icon where the Lovable design puts it (PersonCard
                contact-top-tools): top right, beside Close, 24px, no words. */}
            {p && <span data-sheet-mailchimp><MailchimpIcon person={p} locationId={p.locationId} fetchImpl={fetchImpl} size={24} /></span>}
            <button type="button" className="nu-close" onClick={onClose} aria-label="Close" title="Close" data-close><IconX /></button>
          </div>
        </div>
        <div className="nu-mast">
          {problem && <p className="nu-quiet" role="alert" data-sheet-problem>We couldn&rsquo;t open this person ({problem}). Nothing has been changed.</p>}
          {!problem && !p && <p className="nu-quiet" data-sheet-loading>Opening…</p>}
          {p && (
            <div className="nu-identity">
              <div className="nu-avatar" aria-hidden="true">{initials(p.name)}</div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <h2 data-person-name>{p.name}</h2>
                {(p.company || p.cityLine) && <p className="nu-sub">{[p.company, p.cityLine].filter(Boolean).join(' · ')}</p>}
                <div className="nu-pills">
                  {v?.nurturing ? <span className="nu-pill" data-tone="nurture" data-pill="nurturing">Nurturing</span>
                    : <span className="nu-pill" data-tone="quiet" data-pill="not-nurturing">No longer Nurturing: {WHY_NOT[v?.why] || 'changed'}</span>}
                  {p.needsContactInfo && <span className="nu-pill" data-tone="warn" data-pill="needs-contact">Needs contact info</span>}
                  {p.marketing?.state === 'unsubscribed' && <span className="nu-pill" data-tone="quiet" data-pill="unsubscribed">Said no to marketing: unsubscribed{p.marketing.at ? ` ${dayLabel(p.marketing.at)}` : ''}</span>}
                  {p.marketing?.state === 'opted_out' && <span className="nu-pill" data-tone="quiet" data-pill="opted-out">Said no to marketing</span>}
                </div>
                {onOpenClient && <button type="button" className="nu-btn nu-open" onClick={() => onOpenClient(personId)} data-open-client={personId}>Open full client record</button>}
              </div>
            </div>
          )}
        </div>

        {p && (
          <div className="nu-body">
            <section data-section="why">
              <h3>Why they&rsquo;re here</h3>
              <ul className="nu-why">
                <li><i />Added {dayLabel(p.createdAt)}, {daysAgo(p.createdAt, nowMs).toLocaleString()} days ago.</li>
                <li data-why-card><i />{data.engagements.some((e) => !e.closedAt) ? 'Has an open card on the board.' : 'No open card on the board.'}</li>
                <li data-why-job><i />{data.jobs.some((j) => j.active) ? 'Has a job under way.' : 'No job under way.'}</li>
                <li data-why-quote><i />{data.quotes.some((q) => q.out) ? 'Has a quote waiting for an answer.' : 'No quote waiting for an answer.'}</li>
                <li data-why-booked><i />{data.assessments.some((a) => a.booked) ? 'Has an assessment booked.' : 'No assessment booked.'}</li>
                <li data-why-last><i />{v?.lastActivity
                  ? `Last ${v.lastActivity.kind === 'quote' ? 'quote' : 'assessment'} ${dayLabel(v.lastActivity.at)}, ${daysAgo(v.lastActivity.at, nowMs).toLocaleString()} days ago.`
                  : 'No assessment or quote, ever.'}</li>
              </ul>
            </section>

            <section data-section="contact">
              <h3>Contact</h3>
              {p.needsContactInfo && <p className="nu-quiet" style={{ marginBottom: 10 }} data-needs-contact-line>No email and no phone on file, so nobody can reach them yet. Changing this comes in the next step of the build.</p>}
              <dl>
                <dt>Email</dt><dd>{p.email ? <a href={`mailto:${p.email}`}>{p.email}</a> : 'None'}</dd>
                <dt>Phone</dt><dd>{p.phone ? <a href={`tel:${p.phone}`}>{p.phone}</a> : 'None'}</dd>
                <dt>Address</dt><dd data-address>{p.address || 'None'}</dd>
                {p.preferredContact && <><dt>Prefers</dt><dd>{p.preferredContact}</dd></>}
              </dl>
            </section>

            <section data-section="asked">
              <h3>What they asked for</h3>
              <dl>
                <dt>Came from</dt><dd>{p.source || 'Not recorded'}</dd>
                <dt>Project</dt><dd>{p.projectType || 'Not recorded'}</dd>
                {p.requestDetails && <><dt>They said</dt><dd className="nu-note">{p.requestDetails}</dd></>}
              </dl>
            </section>

            <section data-section="history">
              <h3>History</h3>
              {!data.quotes.length && !data.assessments.length && !data.jobs.length && !data.requests.length && !data.engagements.length && <p className="nu-quiet">Nothing yet: no request, assessment, quote or job.</p>}
              <ul className="nu-list">
                {data.quotes.map((q) => <li key={`q${q.id}`} data-history="quote"><b>{q.counts ? 'Quote' : <s>Draft quote</s>}{money(q.total) ? ` · ${money(q.total)}` : ''}{q.status ? ` · ${q.status}` : ''}</b><span>{dayLabel(q.at)}</span></li>)}
                {data.assessments.map((a) => <li key={`a${a.id}`} data-history="assessment"><b>Assessment{a.status ? ` · ${a.status}` : ''}</b><span>{dayLabel(a.at)}</span></li>)}
                {data.jobs.map((j) => <li key={`j${j.id}`} data-history="job"><b>{j.counts ? 'Job' : <s>Deleted job</s>}{j.title ? ` · ${j.title}` : ''}</b><span>{dayLabel(j.at)}</span></li>)}
                {data.requests.map((r) => <li key={`r${r.id}`} data-history="request"><b>Request{r.status ? ` · ${r.status}` : ''}</b><span>{dayLabel(r.at)}</span></li>)}
                {data.engagements.map((e) => <li key={`e${e.id}`} data-history="engagement"><b>{e.stage}{e.closedReason ? ` · ${closedReasonLabel(e.closedReason)}` : ''}</b><span>{dayLabel(e.closedAt) || ''}</span></li>)}
              </ul>
              {(data.quotes.some((q) => !q.counts) || data.jobs.some((j) => !j.counts)) && <p className="nu-quiet" style={{ marginTop: 10 }}>Struck-through lines don&rsquo;t count: a draft quote was never sent, and a deleted job never happened.</p>}
            </section>

            {p.noMarketing && <p className="nu-nomkt" data-no-marketing-line>{p.name} said no to marketing, so tags and follow-ups can&rsquo;t be set here. Nobody can change that from Nurturing.</p>}

            <section data-section="tags">
              <h3>Tags</h3>
              {data.tags.length ? (
                <div className="nu-chips">{data.tags.map((t) => (
                  <span key={t.id} className="nu-chip" data-tag-chip={t.id}>{t.icon ? `${t.icon} ` : ''}{t.label}
                    {!p.noMarketing && tags.some((x) => x.id === t.id) && <button type="button" aria-label={`Take ${t.label} off`} disabled={tagBusy} onClick={() => changeTag('tag_remove', t.id, t.label)} data-tag-remove={t.id}>×</button>}
                  </span>
                ))}</div>
              ) : <p className="nu-quiet">No tags.</p>}
              {!p.noMarketing && (
                <div className="nu-row">
                  <select className="nu-input" value={addTag} onChange={(e) => setAddTag(e.target.value)} aria-label="Tag to add" disabled={tagBusy} data-tag-pick>
                    <option value="">Add a tag…</option>
                    {tags.filter((t) => !data.tags.some((x) => x.id === t.id)).map((t) => <option key={t.id} value={t.id}>{t.icon ? `${t.icon} ` : ''}{t.label}</option>)}
                  </select>
                  <button type="button" className="nu-btn" disabled={!addTag || tagBusy} onClick={() => changeTag('tag_add', addTag, tags.find((t) => t.id === addTag)?.label || '')} data-tag-add>{tagBusy ? 'Saving…' : 'Add'}</button>
                </div>
              )}
              {tagMsg && <p className="nu-msg" data-tone={tagMsg.tone} role="status" data-tag-msg>{tagMsg.words}</p>}
            </section>

            <section data-section="follow-up">
              <h3>Follow-up</h3>
              {data.followUps?.length ? (
                <ul className="nu-list">{data.followUps.map((f) => <li key={f.id} data-follow-up={f.id}><b>{f.note}</b><span>{fixedDateLabel(f.dueOn)}</span></li>)}</ul>
              ) : <p className="nu-quiet">You have no follow-up on {p.name} yet.</p>}
              {!p.noMarketing && (() => {
                const q = quickDates(new Date(nowMs))
                return (
                  <form onSubmit={(e) => { e.preventDefault(); saveFollowUp() }} data-follow-up-form>
                    <div className="nu-row">
                      <button type="button" className="nu-btn" onClick={() => setDue(q.tomorrow)} aria-pressed={due === q.tomorrow} data-due="tomorrow">Tomorrow</button>
                      <button type="button" className="nu-btn" onClick={() => setDue(q.nextWeek)} aria-pressed={due === q.nextWeek} data-due="week">Next week</button>
                      <input className="nu-input" type="date" min={todayYmd(new Date(nowMs))} value={due} onChange={(e) => setDue(e.target.value)} aria-label="Follow-up date" data-due-input />
                    </div>
                    <div className="nu-row">
                      <textarea className="nu-input" value={note} maxLength={REMINDER_NOTE_MAX} onChange={(e) => setNote(e.target.value)} placeholder="What to follow up about" aria-label="Follow-up note" data-follow-up-note />
                    </div>
                    <div className="nu-row"><button type="submit" className="nu-btn" data-primary disabled={!due || !note.trim() || fuBusy} data-follow-up-save>{fuBusy ? 'Saving…' : 'Set follow-up'}</button></div>
                  </form>
                )
              })()}
              {fuMsg && <p className="nu-msg" data-tone={fuMsg.tone} role="status" data-follow-up-msg>{fuMsg.words}</p>}
            </section>

            <section data-section="touches">
              <h3>Latest touches</h3>
              {data.touchpoints.length ? (
                <ul className="nu-list">{data.touchpoints.map((t) => <li key={t.id}><b>{t.label || 'Touch'}{t.method ? ` · ${t.method}` : ''}</b><span>{dayLabel(t.at)}</span></li>)}</ul>
              ) : <p className="nu-quiet">No touches logged.</p>}
            </section>

            {p.notes && (
              <section data-section="notes">
                <h3>Notes</h3>
                <p className="nu-note">{p.notes}</p>
              </section>
            )}

          </div>
        )}
      </aside>
    </div>
  )
}

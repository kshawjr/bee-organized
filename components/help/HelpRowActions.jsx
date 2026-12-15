// components/help/HelpRowActions.jsx
// ─────────────────────────────────────────────────────────────
// The Help editor's row controls (FL-420). Every control a row has sits
// behind ONE ··· menu: Move up, Move down, Move to another topic/section,
// Rename, Delete. Sections get no Move to — a section has no parent to
// change. Editors only: HelpScreen mounts none of this when canEdit is false,
// and every route behind it 403s anyone else.
//
// The ··· menu is the shared RecordMenu (closes on a click away — it holds no
// typing and no choice waiting). Move to, Rename and Delete each open a window
// on OverlayShell, which closes only by its own buttons: a rename holds
// typing and a delete is an "are you sure?".
//
// Move to lands the row at the BOTTOM of where it goes; Move up then places
// it. The server is the gate on where a row may go (reparentProblem in
// lib/help-content.ts); the picker only offers the legal places so nobody
// meets the refusal in normal use.
// ─────────────────────────────────────────────────────────────
'use client'

import React, { useState } from 'react'
import OverlayShell from '@/components/hive/OverlayShell'
import RecordMenu from '@/components/hive/shared/RecordMenu'
import { T } from '@/components/hive/shared/tokens'
import { inp, lbl } from '@/components/hive/shared/formKit'
import { HELP_LIMITS } from '@/lib/help-content'

const btnPrimary = {
  minHeight: '46px', padding: '10px 18px', background: T.ink.primary, color: T.ink.inverse,
  border: 'none', borderRadius: T.radius.inset, fontFamily: 'inherit', fontWeight: 600, cursor: 'pointer',
}
const btnQuiet = {
  minHeight: '46px', padding: '10px 16px', background: T.surface.raised, color: T.ink.primary,
  border: T.border.control, borderRadius: T.radius.inset, fontFamily: 'inherit', fontWeight: 600, cursor: 'pointer',
}
const btnDangerFill = { ...btnPrimary, background: T.state.danger.strong }

const PLACE = { topic: 'section', item: 'topic' }
const KIND_WORD = { section: 'Section', topic: 'Topic', item: 'Item' }

// ── the ··· on a row ──────────────────────────────────────────
export function HelpRowMenu({ entry, canUp, canDown, onUp, onDown, onMoveTo, onRename, onDelete }) {
  const place = PLACE[entry.kind]
  return (
    // The row behind is itself a button (it opens the section or item): no
    // click or Enter on the menu may reach it.
    <span style={{ display: 'inline-flex', flexShrink: 0 }} data-help-row-menu={entry.id}
      onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
      <RecordMenu ariaLabel={`More for ${entry.title}`} triggerSize={44} bare items={[
        { key: 'up', label: 'Move up', onClick: onUp, disabled: !canUp },
        { key: 'down', label: 'Move down', onClick: onDown, disabled: !canDown },
        place && { key: 'moveto', label: `Move to another ${place}…`, onClick: onMoveTo },
        { key: 'rename', label: 'Rename', onClick: onRename },
        { key: 'delete', label: 'Delete', onClick: onDelete, danger: true },
      ]} />
    </span>
  )
}

function SheetHead({ title, sub }) {
  return (
    <div>
      <h2 style={{ fontFamily: 'Georgia,serif', fontSize: '20px', fontWeight: 600, color: T.ink.primary, margin: 0, overflowWrap: 'anywhere' }}>{title}</h2>
      {sub && <p style={{ fontSize: '13.5px', color: T.ink.muted, margin: '4px 0 0', lineHeight: 1.45 }}>{sub}</p>}
    </div>
  )
}

const sheetBody = (isMobile) => ({ padding: isMobile ? '0 16px 28px' : '0 24px 24px', display: 'flex', flexDirection: 'column', gap: '14px', fontFamily: '"DM Sans",system-ui,sans-serif' })

async function send(url, method, body) {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
  return data
}

// ── Move to another topic or section ─────────────────────────
// Items: every topic, grouped under its section. Topics: every section.
// Where it sits now is shown and cannot be picked.
export function MoveToSheet({ isMobile, entry, sections, onClose, onDone }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const place = PLACE[entry.kind]

  async function go(dest) {
    if (busy) return
    setBusy(true); setError(null)
    try {
      await send(`/api/help/entries/${entry.id}/move`, 'POST', { parent_id: dest.id })
      onDone(`Moved to ${dest.title}`)
    } catch (err) {
      setError(err?.message || 'Couldn’t move that. Please try again.')
      setBusy(false)
    }
  }

  const destBtn = (dest, here, indent) => (
    <button key={dest.id} type="button" disabled={here || busy} onClick={() => go(dest)} data-help-dest={dest.id}
      style={{ display: 'flex', alignItems: 'center', gap: '10px', width: '100%', minHeight: '48px', textAlign: 'left', padding: `10px 14px 10px ${indent}px`, background: 'transparent', border: 'none', borderTop: T.border.thin, fontFamily: 'inherit', fontSize: '15px', color: here ? T.ink.quiet : T.ink.primary, cursor: here ? 'default' : 'pointer' }}>
      <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{dest.icon ? `${dest.icon} ` : ''}{dest.title}</span>
      {here && <span style={{ fontSize: '12.5px', color: T.ink.quiet, whiteSpace: 'nowrap' }}>Here now</span>}
    </button>
  )

  return (
    <OverlayShell isMobile={isMobile} onClose={onClose} maxWidth={520}>
      <div style={sheetBody(isMobile)}>
        <SheetHead title={`Move “${entry.title}”`} sub={`Pick the ${place} it should go into. It goes to the bottom there, then Move up puts it in place.`} />
        <div style={{ border: T.border.thin, borderRadius: T.radius.inset, overflow: 'hidden' }} data-help-move-list>
          {entry.kind === 'item'
            ? sections.map((s, si) => (
              <div key={s.id}>
                <div style={{ padding: '9px 14px', background: T.surface.sunken || T.surface.hover, borderTop: si ? T.border.thin : 'none', fontFamily: 'Georgia,serif', fontWeight: 600, fontSize: '14.5px', color: T.ink.primary }}>
                  {s.icon ? `${s.icon} ` : ''}{s.title}
                </div>
                {s.children.length
                  ? s.children.map(t => destBtn(t, t.id === entry.parent_id, 28))
                  : <div style={{ padding: '10px 14px 10px 28px', borderTop: T.border.thin, fontSize: '13.5px', color: T.ink.quiet }}>No topics yet</div>}
              </div>
            ))
            : sections.map((s, si) => (
              <div key={s.id} style={si ? {} : { marginTop: '-1px' }}>{destBtn(s, s.id === entry.parent_id, 14)}</div>
            ))}
        </div>
        {error && <p style={{ fontSize: '13.5px', color: T.state.danger.strong, margin: 0 }}>{error}</p>}
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button type="button" onClick={onClose} style={btnQuiet}>Cancel</button>
        </div>
      </div>
    </OverlayShell>
  )
}

// ── Rename ────────────────────────────────────────────────────
// The name only. A section's emoji rides along here because the row pencil
// that used to edit it is gone; an item's lead, video and steps are edited
// from the item itself (the pencil on its page).
export function RenameSheet({ isMobile, entry, onClose, onDone }) {
  const [title, setTitle] = useState(entry.title || '')
  const [icon, setIcon] = useState(entry.icon || '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const canSave = title.trim().length > 0 && !busy

  async function save() {
    if (!canSave) return
    setBusy(true); setError(null)
    try {
      await send(`/api/help/entries/${entry.id}`, 'PATCH', entry.kind === 'section' ? { title: title.trim(), icon: icon.trim() } : { title: title.trim() })
      onDone(`Renamed to ${title.trim()}`)
    } catch (err) {
      setError(err?.message || 'Couldn’t save. Please try again.')
      setBusy(false)
    }
  }

  return (
    <OverlayShell isMobile={isMobile} onClose={onClose} maxWidth={480}>
      <div style={sheetBody(isMobile)}>
        <SheetHead title="Rename" sub={`${KIND_WORD[entry.kind]}. Owners see the new name straight away.`} />
        <div>
          <label style={lbl} htmlFor="help-rename">Name</label>
          <input id="help-rename" value={title} maxLength={HELP_LIMITS.title} onChange={e => setTitle(e.target.value)} style={inp}
            autoFocus={!isMobile} onKeyDown={e => { if (e.key === 'Enter') save() }} />
        </div>
        {entry.kind === 'section' && (
          <div>
            <label style={lbl} htmlFor="help-rename-icon">Icon (one emoji, optional)</label>
            <input id="help-rename-icon" value={icon} maxLength={HELP_LIMITS.icon} onChange={e => setIcon(e.target.value)} style={{ ...inp, width: '90px' }} />
          </div>
        )}
        {error && <p style={{ fontSize: '13.5px', color: T.state.danger.strong, margin: 0 }}>{error}</p>}
        <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <button type="button" onClick={onClose} style={btnQuiet}>Cancel</button>
          <button type="button" onClick={save} disabled={!canSave} style={{ ...btnPrimary, opacity: canSave ? 1 : 0.55 }}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </OverlayShell>
  )
}

// ── Delete ────────────────────────────────────────────────────
export function DeleteSheet({ isMobile, entry, onClose, onDone }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const extra = entry.kind === 'section'
    ? ' Its topics and items go with it, and restoring the section brings them all back.'
    : entry.kind === 'topic' ? ' Its items go with it, and restoring the topic brings them back.' : ''

  async function go() {
    if (busy) return
    setBusy(true); setError(null)
    try {
      await send(`/api/help/entries/${entry.id}`, 'DELETE')
      onDone(`${entry.title} deleted. It can be restored.`)
    } catch (err) {
      setError(err?.message || 'Couldn’t delete. Please try again.')
      setBusy(false)
    }
  }

  return (
    <OverlayShell isMobile={isMobile} onClose={onClose} maxWidth={480}>
      <div style={sheetBody(isMobile)}>
        <SheetHead title={`Delete “${entry.title}”?`} sub={KIND_WORD[entry.kind]} />
        <p style={{ margin: 0, padding: '11px 12px', background: T.surface.hover, border: T.border.thin, borderRadius: T.radius.control, fontSize: '14px', color: T.ink.secondary, lineHeight: 1.5 }}>
          Owners stop seeing it straight away. Nothing is erased: it goes to Recently deleted at the bottom of Help, and you can put it back.{extra}
        </p>
        {error && <p style={{ fontSize: '13.5px', color: T.state.danger.strong, margin: 0 }}>{error}</p>}
        <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <button type="button" onClick={onClose} style={btnQuiet}>Cancel</button>
          <button type="button" onClick={go} disabled={busy} style={btnDangerFill}>{busy ? 'Deleting…' : 'Delete'}</button>
        </div>
      </div>
    </OverlayShell>
  )
}

// ── Recently deleted ──────────────────────────────────────────
// The top-most deleted rows (a deleted section's topics are not listed on
// their own — restoring the section brings them). Always shown to editors,
// so it can be found even when empty.
const when = (iso) => {
  try { return new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) } catch { return '' }
}

export function RecentlyDeleted({ deleted, onRestore, busy }) {
  return (
    <section style={{ marginTop: '26px' }} data-help-recently-deleted>
      <h2 style={{ fontFamily: 'Georgia,serif', fontSize: '17px', fontWeight: 600, color: T.ink.primary, margin: '0 0 4px' }}>Recently deleted</h2>
      <p style={{ fontSize: '13px', color: T.ink.muted, margin: '0 0 10px' }}>Only you and other editors see this. Restore puts a row back where it was, with everything that was under it.</p>
      <div style={{ border: T.border.card, borderRadius: T.radius.inset, background: T.surface.raised, overflow: 'hidden' }}>
        {deleted.length === 0 && <p style={{ margin: 0, padding: '12px 14px', fontSize: '14px', color: T.ink.quiet }}>Nothing deleted.</p>}
        {deleted.map((d, i) => (
          <div key={d.id} data-help-deleted={d.id} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 12px 10px 14px', borderTop: i ? T.border.thin : 'none', minHeight: '56px' }}>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', fontSize: '15px', fontWeight: 600, color: T.ink.primary }}>
                <span style={{ overflowWrap: 'anywhere' }}>{d.title}</span>
                <span style={{ fontSize: '11px', fontWeight: 500, color: T.ink.muted, border: T.border.thin, borderRadius: '4px', padding: '1px 6px' }}>{KIND_WORD[d.kind] || d.kind}</span>
              </span>
              <span style={{ display: 'block', fontSize: '12.5px', color: T.ink.quiet, marginTop: '2px' }}>
                {d.where ? `From ${d.where} · ` : ''}{when(d.deleted_at)}
              </span>
            </span>
            <button type="button" onClick={() => onRestore(d)} disabled={busy} className="bee-small-action"
              style={{ minHeight: '40px', padding: '6px 14px', background: T.surface.raised, border: T.border.control, borderRadius: T.radius.control, fontFamily: 'inherit', fontWeight: 600, color: T.ink.primary, cursor: 'pointer', flexShrink: 0 }}>
              Restore
            </button>
          </div>
        ))}
      </div>
    </section>
  )
}

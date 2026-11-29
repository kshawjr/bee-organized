// components/hive/shared/MailchimpIcon.jsx
// ─────────────────────────────────────────────────────────────
// THE MAILCHIMP ICON ON A PERSON (Kevin, 2026-11-28 night) — the only
// Mailchimp control. No tick box about Mailchimp survives anywhere.
//
//   lit   (warm yellow, envelope)        in Mailchimp, or on the way
//   grey  (grey, envelope struck through) out of Mailchimp; never added back
//                                         by any automatic route
//   off   (grey, dashed, cannot press)    no email, or said no to marketing
//
// It affects MAILCHIMP ONLY: greying never takes anyone out of Nurturing.
// Shown only where Mailchimp is open (lib/mailchimp-rollout.ts).
//
// Two forms:
//   <MailchimpIcon person locationId />        a person who exists: a press
//       saves at once (POST /api/leads/:id/mailchimp-icon). Putting someone
//       back who Mailchimp will not take shows the centre "Not sent to
//       Mailchimp" dialog.
//   <MailchimpIconToggle out onChange />       inside a form (the close
//       screen, the Nurturing Add): the screen saves it with the rest.
// ─────────────────────────────────────────────────────────────
'use client'

import React, { useState } from 'react'
import { iconState } from './mailchimpIconState'
import { showMailchimpRefused } from './MailchimpRefusedDialog'
import { mailchimpOpenFor } from '@/lib/mailchimp-rollout'
import { T } from './tokens'

const M = T.mailchimp
const LIT = { bg: M.litBg, fg: M.litInk, border: M.litBorder }
const GREY = { bg: M.greyBg, fg: M.greyInk, border: M.greyBorder }

function Glyph({ struck, color }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m3 7 9 6 9-6" />
      {struck && <path d="M4 20 20 4" strokeWidth="2.2" />}
    </svg>
  )
}

/** The round button, drawn the same everywhere. */
export function IconFace({ lit, off = false, busy = false, label, hint, onPress, size = 36, showLabel = false, testId = 'mailchimp-icon' }) {
  const c = lit ? LIT : GREY
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
      <button type="button" data-testid={testId} data-lit={lit ? 'true' : 'false'} data-off={off ? 'true' : undefined}
        aria-pressed={lit} aria-label={`Mailchimp: ${label}`} title={hint} disabled={off || busy} onClick={onPress}
        style={{ width: `${size}px`, height: `${size}px`, minWidth: '44px', minHeight: '44px', borderRadius: '999px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          background: c.bg, border: `1px ${off ? 'dashed' : 'solid'} ${c.border}`, cursor: off ? 'default' : 'pointer', opacity: busy ? 0.6 : 1, padding: 0, flexShrink: 0 }}>
        <Glyph struck={!lit} color={c.fg} />
      </button>
      {showLabel && <span data-testid={`${testId}-label`} style={{ fontSize: '12.5px', lineHeight: 1.3, color: lit ? M.litLabel : M.greyLabel }}>{label}</span>}
    </span>
  )
}

export default function MailchimpIcon({ person, locationId, fetchImpl = null, onChanged = () => {}, size = 36, showLabel = false, readOnly = false }) {
  const [over, setOver] = useState(null) // the answer after a press, until the person is read again
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState(null)
  if (!person || !mailchimpOpenFor(locationId)) return null
  const view = { ...person, ...(over || {}) }
  const s = iconState(view)

  async function press() {
    if (busy || !s.canToggle || readOnly) return
    const out = s.lit
    setBusy(true); setProblem(null)
    try {
      const res = await (fetchImpl || fetch)(`/api/leads/${encodeURIComponent(person.id)}/mailchimp-icon`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ out, how: 'icon' }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) { setProblem(j?.words || 'That didn’t save. Nothing was changed. Try again.'); return }
      const next = out
        ? { mailchimpChoice: 'out', mailchimp_choice: 'out' }
        : { mailchimpChoice: null, mailchimp_choice: null, mailchimpStatus: j?.mailchimp?.sent ? 'subscribed' : (j?.mailchimp?.outcome === 'already_there' ? 'already_in_mailchimp' : view.mailchimpStatus ?? view.mailchimp_status ?? null), mailchimp_status: undefined }
      setOver(next)
      onChanged({ out, result: j })
      if (!out) showMailchimpRefused({ name: person.name, did: null, result: j?.mailchimp })
    } catch {
      setProblem('That didn’t save. Check the connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <span data-mailchimp-icon style={{ display: 'inline-flex', flexDirection: 'column', gap: '4px' }}>
      <IconFace lit={s.lit} off={!s.canToggle || readOnly} busy={busy} label={s.label} hint={s.hint} onPress={press} size={size} showLabel={showLabel} />
      {problem && <span role="alert" data-testid="mailchimp-icon-problem" style={{ fontSize: '12px', color: M.problem }}>{problem}</span>}
    </span>
  )
}

/** Inside a form: lit by default; the screen saves the answer with the rest. */
export function MailchimpIconToggle({ out = false, onChange = () => {}, disabled = false, hasEmail = true, locationId }) {
  if (!mailchimpOpenFor(locationId)) return null
  const off = disabled || !hasEmail
  const lit = !out && hasEmail
  const label = !hasEmail ? 'No email, so not in Mailchimp' : out ? 'Keep them out of Mailchimp' : 'They go to Mailchimp'
  const hint = !hasEmail ? 'No email address, so they can’t be in Mailchimp.' : out ? 'They won’t be added to Mailchimp. Tap to let them go.' : 'Tap to keep them out of Mailchimp — a bad email, say. They stay in Nurturing either way.'
  return (
    <div data-mailchimp-toggle style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 12px', border: `1px solid ${M.rule}`, borderRadius: '10px' }}>
      <IconFace lit={lit} off={off} label={label} hint={hint} onPress={() => onChange(!out)} testId="mailchimp-toggle" />
      <div style={{ minWidth: 0 }}>
        <p style={{ margin: 0, fontSize: '14px', fontWeight: 600 }}>{label}</p>
        <p style={{ margin: '2px 0 0', fontSize: '12px', color: M.greyLabel }}>{hasEmail ? 'Mailchimp only. They stay in Nurturing either way.' : 'Add an email to send them.'}</p>
      </div>
    </div>
  )
}

// app/api/cron/mailchimp-waiting/route.ts
//
// FL-137/135 fix 1 (Kevin, 2026-11-28): every hour, people an owner chose to
// send to Mailchimp who could not be sent yet (a live journey, Mailchimp
// unreachable, sending switched off, set-up not finished) are tried again —
// lib/mailchimp-waiting.ts. For every location the roll-out list opens
// (today: Test Location only): ONE journey check for the location, every
// lock again per person, given up 30 days after the choice.
//
// Its own hourly job, beside the mailchimp-sweep (at :45; the sweep is at
// :15), so the sweep's proof that it loads no sender stays as it was: this
// one loads the one-person add, which emails nobody but does write to
// Mailchimp. Answers with counts only, never a name or an address.
//
// Auth: Vercel cron sends `Authorization: Bearer <CRON_SECRET>`; manual runs
// may pass `?secret=<value>`, as send-drips does. No CRON_SECRET → refused.

import { NextRequest, NextResponse } from 'next/server'
import { MAILCHIMP_OPEN_LOCATIONS } from '@/lib/mailchimp-rollout'
import { retryWaiting } from '@/lib/mailchimp-waiting'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret) return NextResponse.json({ error: 'cron_secret_not_configured' }, { status: 500 })
  const header = req.headers.get('authorization')
  const queryToken = req.nextUrl.searchParams.get('secret')
  if (header !== `Bearer ${secret}` && queryToken !== secret) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }

  const results: Record<string, unknown> = {}
  for (const [id, name] of Object.entries(MAILCHIMP_OPEN_LOCATIONS)) {
    try {
      const w = await retryWaiting(id)
      results[name] = w
      if (!w.ok) console.error('[mailchimp-waiting] not run', { location: name, reason: w.reason })
      else if (w.tried || w.waiting || w.gaveUp) console.log('[mailchimp-waiting]', { location: name, ...w })
    } catch (e: any) {
      console.error('[mailchimp-waiting] failed', { location: name, error: String(e?.message || e).slice(0, 200) })
      results[name] = { ok: false, reason: 'crashed' }
    }
  }
  return NextResponse.json({ ok: true, results })
}

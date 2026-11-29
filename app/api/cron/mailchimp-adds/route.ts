// app/api/cron/mailchimp-adds/route.ts
//
// Kevin, 2026-11-28 night: Mailchimp is anyone past the Inbox. Every hour,
// for every location the roll-out list opens (today: Test Location only),
// lib/mailchimp-waiting.ts sends the people who should be in Mailchimp and
// are not yet, and tries again anyone held up — but ONLY where the location's
// Mailchimp set-up is finished (and connected, an audience, Kevin's switch
// on). ONE journey check per location per hour; every lock again per person;
// given up 30 days after first held up.
// Then it keeps the two status tags current for people already in the
// audience (lib/mailchimp-tag-refresh.ts), behind the same tag lock.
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
import { runMailchimpAdds } from '@/lib/mailchimp-waiting'
import { refreshStatusTags } from '@/lib/mailchimp-tag-refresh'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'
export const maxDuration = 300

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
      const w = await runMailchimpAdds(id)
      const t = await refreshStatusTags(id)
      results[name] = { adds: w, tags: t }
      if (!w.ok) { if (w.reason !== 'not_ready') console.error('[mailchimp-adds] not run', { location: name, reason: w.reason }) }
      else if (w.tried || w.waiting || w.gaveUp) console.log('[mailchimp-adds]', { location: name, ...w })
      if (!t.ok) { if (t.reason !== 'not_ready') console.error('[mailchimp-tag-refresh] not run', { location: name, reason: t.reason }) }
      else if (t.changed || t.failed) console.log('[mailchimp-tag-refresh]', { location: name, changed: t.changed, failed: t.failed, perTag: t.perTag, blockedBy: t.blockedBy.length })
    } catch (e: any) {
      console.error('[mailchimp-adds] failed', { location: name, error: String(e?.message || e).slice(0, 200) })
      results[name] = { ok: false, reason: 'crashed' }
    }
  }
  return NextResponse.json({ ok: true, results })
}

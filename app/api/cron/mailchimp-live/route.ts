// app/api/cron/mailchimp-live/route.ts
//
// THE ONE LIVE MAILCHIMP SYNC (Kevin, 2026-11-29), every 15 minutes
// (vercel.json). Takes the records the database marked "changed" (clients,
// Nurturing, the Network & Partners list) and sends Mailchimp only what
// differs from what it last sent — lib/mailchimp-live.ts, where every lock
// lives. It replaces the hourly adds and the hourly tag refresh.
//
// Answers with counts only, never a name or an address.
//
// Auth: Vercel cron sends `Authorization: Bearer <CRON_SECRET>`; manual runs
// may pass `?secret=<value>`, as send-drips does. No CRON_SECRET → refused.

import { NextRequest, NextResponse } from 'next/server'
import { runLiveSync } from '@/lib/mailchimp-live'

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
  try {
    const report = await runLiveSync()
    const saidNo = Object.values(report.saidNo || {})
    console.log('[mailchimp-live] run', { saidNo: saidNo.reduce((n, r) => n + r.saidNo, 0), bounced: saidNo.reduce((n, r) => n + r.bounced, 0), saidNoFailed: saidNo.filter((r) => !r.ok).length, due: report.due, locations: report.locations, added: report.added, updated: report.updated, archived: report.archived, held: report.held, gaveUp: report.gaveUp })
    if (report.stopped && report.stopped !== 'time_budget') console.error('[mailchimp-live] stopped', { reason: report.stopped })
    return NextResponse.json({ ok: true, report })
  } catch (e: any) {
    console.error('[mailchimp-live] failed', { error: String(e?.message || e).slice(0, 200) })
    return NextResponse.json({ ok: false, reason: 'crashed' }, { status: 500 })
  }
}

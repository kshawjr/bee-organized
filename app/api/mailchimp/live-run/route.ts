// app/api/mailchimp/live-run/route.ts
//
// THE LIVE SYNC, ONCE, ON DEMAND (Kevin, 2026-11-29). Preview sites do not run
// scheduled jobs, so this is how the one live sync (lib/mailchimp-live.ts) is
// proven on a preview against Test Location's real Mailchimp list, before it
// goes to main.
//
// WHO: Kevin's own account and nobody else — the signed-in user must be his
// hub_users row AND a super admin. Anyone else (another super admin
// included) is told the address does not exist (404), never "forbidden".
// WHERE: Test Location only, behind the same roll-out lock as every Mailchimp
// route (resolveMailchimpTarget), and every lock the worker itself holds.
//
//   GET                    — a DRY RUN: reads only (Bee Hub, and Mailchimp by GET,
//                            the journey check included). Shows, per contact,
//                            what the real run would do. Writes nothing.
//   POST { "real": true }  — the real run, once: exactly what the 15-minute job
//                            does, for Test Location only.
//   POST anything else     — a dry run.
//
// The answer names Test Location's contacts by address (test records), for
// Kevin only. The Mailchimp token never leaves the server.

import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase-server'
import { resolveMailchimpTarget } from '@/lib/mailchimp-oauth-guard'
import { runLiveSync } from '@/lib/mailchimp-live'
import { LIVE_RUN_USER, LIVE_RUN_LOCATION } from '@/lib/mailchimp-live-run'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300


const notFound = () => NextResponse.json({ error: 'not_found' }, { status: 404 })

async function run(real: boolean) {
  const supabase = await createServerSupabaseClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user || user.id !== LIVE_RUN_USER) return notFound()
  const { data: me } = await supabase.from('hub_users').select('id, role').eq('id', user.id).maybeSingle()
  if (!me || me.role !== 'super_admin') return notFound()
  const t = await resolveMailchimpTarget(supabase, user.id, LIVE_RUN_LOCATION)
  if (!t.ok || t.locationUuid !== LIVE_RUN_LOCATION) return notFound()
  const report = await runLiveSync({ dryRun: !real, onlyLocation: LIVE_RUN_LOCATION })
  console.log('[mailchimp-live-run]', JSON.stringify({ real, due: report.due, added: report.added, updated: report.updated, archived: report.archived, held: report.held, stopped: report.stopped }))
  return NextResponse.json({ ok: true, real, report })
}

export async function GET(_request: NextRequest) {
  return run(false)
}

export async function POST(request: NextRequest) {
  let body: any = {}
  try { body = await request.json() } catch { /* a dry run */ }
  return run(body?.real === true)
}

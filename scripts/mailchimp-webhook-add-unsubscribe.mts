// scripts/mailchimp-webhook-add-unsubscribe.mts
//
// FL-136 (Kevin, 2026-12-10): Test Location's existing notification to Bee Hub
// (Mailchimp's id 4c44c99a46, made by scripts/mailchimp-webhook-setup.mts) tells
// Bee Hub about "subscribe" only. This ADDS "unsubscribe" and "cleaned" to that
// same notification — it is updated, never replaced, and its address, its
// sources and its "subscribe" stay exactly as they are. Kevin runs it, after
// the code is live (Mailchimp checks the address answers).
//
//   node scripts/mailchimp-webhook-add-unsubscribe.mts         # look only: what it would change
//   node scripts/mailchimp-webhook-add-unsubscribe.mts --yes   # changes it
//
// Refuses: any location but the one lib/mailchimp-rollout.ts opens; a list
// without exactly that notification to Bee Hub; a notification whose address is
// not Bee Hub's. Reads Mailchimp's token from the location's row at run time
// and never prints it, or the key in the address.

import { readFileSync } from 'node:fs'
import { MAILCHIMP_OPEN_LOCATIONS } from '../lib/mailchimp-rollout.ts'

const ORIGIN = 'https://beehive.beeorganized.com'
const HOOK_ID = '4c44c99a46'
const YES = process.argv.includes('--yes')

const env: Record<string, string> = {}
for (const line of readFileSync('.env.local', 'utf8').split('\n')) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
  if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '')
}
const SB_URL = env.NEXT_PUBLIC_SUPABASE_URL, SB_KEY = env.SUPABASE_SERVICE_ROLE_KEY
if (!SB_URL || !SB_KEY) { console.error('No database settings in .env.local. Nothing done.'); process.exit(1) }

const ids = Object.keys(MAILCHIMP_OPEN_LOCATIONS)
if (ids.length !== 1) { console.error(`Expected exactly one open location, found ${ids.length}. Nothing done.`); process.exit(1) }
const LOC = ids[0]
const r = await fetch(`${SB_URL}/rest/v1/locations?id=eq.${LOC}&select=id,name,mailchimp_connected,mailchimp_list_id,mailchimp_list_name,mailchimp_access_token,mailchimp_server_prefix`, {
  headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` },
})
const [loc] = await r.json() as any[]
if (!loc || loc.name !== MAILCHIMP_OPEN_LOCATIONS[LOC]) { console.error('Location not found or not the open one. Nothing done.'); process.exit(1) }
if (!loc.mailchimp_connected || !loc.mailchimp_list_id || !loc.mailchimp_access_token || !loc.mailchimp_server_prefix) {
  console.error(`${loc.name} is not connected to a Mailchimp list. Nothing done.`); process.exit(1)
}
const token: string = loc.mailchimp_access_token
const hide = (s: string) => s.split(token).join('[token]').replace(/([?&]k=)[0-9a-f]+/g, '$1[key]')
const base = `https://${loc.mailchimp_server_prefix}.api.mailchimp.com/3.0/lists/${loc.mailchimp_list_id}/webhooks`
const auth = { Authorization: `Bearer ${token}` }

const got = await fetch(`${base}/${HOOK_ID}`, { headers: auth })
const hook: any = await got.json().catch(() => ({}))
if (got.status !== 200) { console.error(hide(`Mailchimp answered ${got.status} reading notification ${HOOK_ID}. Nothing done.`)); process.exit(1) }
if (!String(hook.url || '').startsWith(`${ORIGIN}/api/mailchimp/webhook`)) { console.error(hide(`Notification ${HOOK_ID} does not point at Bee Hub (${hook.url}). Nothing done.`)); process.exit(1) }

const events = { ...hook.events, unsubscribe: true, cleaned: true }
console.log(`Location:      ${loc.name}`)
console.log(`List:          ${loc.mailchimp_list_name || loc.mailchimp_list_id}`)
console.log(`Notification:  ${HOOK_ID} → ${hide(hook.url)}`)
console.log(`Events now:    ${JSON.stringify(hook.events)}`)
console.log(`Events after:  ${JSON.stringify(events)}`)
console.log(`Sources:       ${JSON.stringify(hook.sources)} (unchanged)`)
if (hook.events?.unsubscribe && hook.events?.cleaned) { console.log('\nAlready tells Bee Hub about unsubscribes and cleaned addresses. Nothing done.'); process.exit(0) }
if (!YES) { console.log('\nLook only. Nothing was changed. Run again with --yes to change it.'); process.exit(0) }

const done = await fetch(`${base}/${HOOK_ID}`, { method: 'PATCH', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ events }) })
const dj: any = await done.json().catch(() => ({}))
if (done.status !== 200) { console.error(hide(`Mailchimp refused (${done.status}): ${dj.detail || dj.title || ''}`)); process.exit(1) }
console.log(`\nChanged. Events now: ${JSON.stringify(dj.events)}`)

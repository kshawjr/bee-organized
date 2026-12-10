// lib/mailchimp-notification.ts
// ─────────────────────────────────────────────────────────────
// THE LIST'S NOTIFICATION TO BEE HUB, made by Bee Hub itself (Kevin,
// 2026-12-10, before Portland, Palm Beach and Northwest Arkansas connect).
//
// Before this, nothing in the app made one: a new location connected with NO
// notification at all, and the only one that existed (Test Location's,
// 4c44c99a46) was made by hand with scripts/mailchimp-webhook-setup.mts and
// told Bee Hub about "subscribe" only.
//
// ensureNotification makes sure the location's CURRENT audience notifies
// Bee Hub of subscribe, unsubscribe AND cleaned, at the address with the key
// for the location's CURRENT connection (lib/mailchimp-webhook-key.ts — a
// reconnect gets a new token, so a new key):
//   · none to Bee Hub on that audience → one is created;
//   · one already there → its address and its three events are put right
//     (PATCH); every other event and its sources are left exactly as they are;
//   · already right → nothing is written.
// Only notifications whose address is Bee Hub's own webhook for THIS location
// are ever touched; an owner's other notifications never are.
//
// Called when the owner chooses their audience (app/api/mailchimp/audiences)
// and at the start of every 15-minute run (lib/mailchimp-live.ts), so a
// failure at either is put right by the next. Mailchimp checks the address
// answers before it saves the notification, which is why the address is the
// live site's, not wherever this code runs.
// ─────────────────────────────────────────────────────────────

import { apiBase } from './mailchimp'
import { mailchimpWebhookUrl } from './mailchimp-webhook-key'

export const NOTIFY_ORIGIN = 'https://beehive.beeorganized.com'
export const NOTIFY_PATH = '/api/mailchimp/webhook'
/** The three things Bee Hub must be told about. */
export const NOTIFY_EVENTS = { subscribe: true, unsubscribe: true, cleaned: true } as const

type Loc = { id: string; listId: string; token: string; prefix: string }
type Deps = { fetchImpl?: (url: string, init: any) => Promise<any>; dryRun?: boolean }
export type NotifyResult =
  | { ok: true; did: 'created' | 'updated' | 'already' | 'would_create' | 'would_update' }
  | { ok: false; reason: 'no_address' | 'unreadable' | 'refused'; detail?: string }

const isOurs = (hookUrl: unknown, locationId: string) => {
  const u = String(hookUrl || '')
  return u.startsWith(NOTIFY_ORIGIN + NOTIFY_PATH + '?') && new URL(u).searchParams.get('l') === locationId
}

export async function ensureNotification(loc: Loc, deps: Deps = {}): Promise<NotifyResult> {
  const doFetch = deps.fetchImpl || ((url: string, init: any) => fetch(url, init) as any)
  const url = mailchimpWebhookUrl(NOTIFY_ORIGIN, loc.token, loc.id)
  if (!url) return { ok: false, reason: 'no_address' }
  const base = `${apiBase(loc.prefix)}lists/${encodeURIComponent(loc.listId)}/webhooks`
  const auth = { Authorization: `Bearer ${loc.token}` }
  let hooks: any[]
  try {
    const res = await doFetch(base, { method: 'GET', headers: auth, cache: 'no-store' })
    if (res.status !== 200) return { ok: false, reason: 'unreadable', detail: `http ${res.status}` }
    const body = JSON.parse(await res.text())
    hooks = Array.isArray(body?.webhooks) ? body.webhooks : []
  } catch (e: any) { return { ok: false, reason: 'unreadable', detail: String(e?.message || e).slice(0, 100) } }

  const ours = hooks.find((h) => isOurs(h?.url, loc.id))
  if (!ours) {
    if (deps.dryRun) return { ok: true, did: 'would_create' }
    const res = await doFetch(base, {
      method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, cache: 'no-store',
      body: JSON.stringify({ url, events: { subscribe: true, unsubscribe: true, cleaned: true, profile: false, upemail: false, campaign: false }, sources: { user: true, admin: true, api: true } }),
    })
    return res.status === 200 ? { ok: true, did: 'created' } : { ok: false, reason: 'refused', detail: `http ${res.status}` }
  }
  const eventsRight = Object.keys(NOTIFY_EVENTS).every((k) => ours.events?.[k] === true)
  if (ours.url === url && eventsRight) return { ok: true, did: 'already' }
  if (deps.dryRun) return { ok: true, did: 'would_update' }
  const res = await doFetch(`${base}/${encodeURIComponent(String(ours.id))}`, {
    method: 'PATCH', headers: { ...auth, 'Content-Type': 'application/json' }, cache: 'no-store',
    body: JSON.stringify({ url, events: { ...(ours.events || {}), ...NOTIFY_EVENTS } }),
  })
  return res.status === 200 ? { ok: true, did: 'updated' } : { ok: false, reason: 'refused', detail: `http ${res.status}` }
}

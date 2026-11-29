// lib/mailchimp-member-archive.ts
// ─────────────────────────────────────────────────────────────
// THE GREY ICON'S TWO MAILCHIMP WRITES (Kevin, 2026-11-28 night: "graying
// the icon archives the person in Mailchimp, reversible. A person's own
// unsubscribe stays permanent.")
//
//   archiveMember          DELETE /lists/{id}/members/{hash} — Mailchimp's
//                          ARCHIVE (not the permanent delete, which is a
//                          separate POST …/actions/delete-permanent and is
//                          never called). Only ever for someone whose status
//                          Mailchimp reports as subscribed or pending: an
//                          unsubscribed or cleaned person is never archived,
//                          so their own "no" can never be hidden under an
//                          archive and later undone.
//   restoreArchivedMember  PUT /lists/{id}/members/{hash} with status
//                          'subscribed' — Mailchimp's way to bring an
//                          archived contact back. Called ONLY from
//                          addOneLeadToMailchimp, ONLY for someone Bee Hub
//                          itself archived (BEE_HUB_ARCHIVED) and who
//                          Mailchimp still reports as archived, and only
//                          after every add lock (journeys, no-marketing list,
//                          refusals) has passed.
//
// These are the only member writes besides the batch add. Neither emails
// anyone from Bee Hub. NOT YET PROVEN against a real Mailchimp audience
// (2026-11-28): proven with a fake Mailchimp only.
// ─────────────────────────────────────────────────────────────

import { createHash } from 'crypto'

const MAX_MAILCHIMP_RETRIES = 3
/** Mailchimp's member id: md5 of the lowercased address. */
export const memberHash = (email: string) => createHash('md5').update(String(email).trim().toLowerCase()).digest('hex')

/** leads.mailchimp_status values that mean "Bee Hub archived them; it may put them back". */
export const BEE_HUB_ARCHIVED: ReadonlySet<string> = new Set(['archived_by_bee_hub', 'waiting_restore', 'gave_up_restore'])
/** Mailchimp statuses Bee Hub may archive. Never unsubscribed, cleaned or transactional. */
export const ARCHIVABLE: ReadonlySet<string> = new Set(['subscribed', 'pending'])

type Http = { doFetch: (url: string, init: any) => Promise<any>; sleep: (ms: number) => Promise<void>; token: string }

async function call(h: Http, method: 'DELETE' | 'PUT', url: string, body?: unknown): Promise<{ ok: true } | { ok: false; status: number; detail: string }> {
  for (let attempt = 0; ; attempt++) {
    let res: any
    try {
      res = await h.doFetch(url, { method, headers: { Authorization: `Bearer ${h.token}`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), cache: 'no-store' })
    } catch (e: any) {
      if (attempt < MAX_MAILCHIMP_RETRIES) { await h.sleep(1000 * 2 ** attempt); continue }
      return { ok: false, status: 0, detail: String(e?.message || e).slice(0, 200) }
    }
    if (res.status >= 200 && res.status < 300) return { ok: true }
    if ((res.status === 429 || res.status >= 500) && attempt < MAX_MAILCHIMP_RETRIES) { await h.sleep(1000 * 2 ** attempt); continue }
    const text = await res.text?.().catch(() => '')
    return { ok: false, status: res.status, detail: `http ${res.status}: ${String(text || '').slice(0, 200)}` }
  }
}

export async function archiveMember(a: Http & { base: string; listId: string; hash: string }) {
  return call(a, 'DELETE', `${a.base}lists/${encodeURIComponent(a.listId)}/members/${a.hash}`)
}

export async function restoreArchivedMember(a: { doFetch: (url: string, init: any) => Promise<any>; sleep: (ms: number) => Promise<void>; token: string; base: string; listId: string; email: string }) {
  return call(a, 'PUT', `${a.base}lists/${encodeURIComponent(a.listId)}/members/${memberHash(a.email)}`, { email_address: a.email, status: 'subscribed', status_if_new: 'subscribed' })
}

// lib/location-close-mailchimp.ts
// Finish closing and Mailchimp (FL-282, Kevin 8 Dec 2026): Bee Hub gives up
// its OWN access — the audience stays with the departing owner, and nothing
// here calls Mailchimp.
//
// The clear itself goes through lib/mailchimp-connection-write clearConnection,
// the one file allowed to write the connection (pinned by
// beta-mailchimp-connection-clears.test.ts), so it is the same clear the
// Mailchimp screen's Disconnect does. This file only reads, and builds the
// copy kept in close_record.

import { clearConnection } from '@/lib/mailchimp-connection-write'

// What the connection looked like when Finish closing cleared it. The access
// token is deliberately NOT copied: keeping it would keep the very access
// Finish closing exists to give up. Its presence is recorded.
export type MailchimpCopy = {
  had_access_token: boolean
  server_prefix: string | null
  account_name: string | null
  list_id: string | null
  list_name: string | null
  sync_live: boolean | null
  connected: boolean | null
  connected_at: string | null
  first_sync_at: string | null
  cleared_at: string
}

export type MailchimpAccess = { has_access: boolean; copy: (clearedAt: string) => MailchimpCopy }

const COLS =
  'mailchimp_connected, mailchimp_access_token, mailchimp_server_prefix, mailchimp_account_name, mailchimp_list_id, mailchimp_list_name, mailchimp_sync_live, mailchimp_connected_at, mailchimp_first_sync_at'

// Throws when the row can't be read — the caller blocks or warns, never guesses.
export async function readMailchimpAccess(db: { from: (t: string) => any }, locationUuid: string): Promise<MailchimpAccess> {
  const { data, error } = await db.from('locations').select(COLS).eq('id', locationUuid).maybeSingle()
  if (error) throw new Error(`Mailchimp connection read failed: ${error.message}`)
  const r: any = data || {}
  return {
    has_access: !!(r.mailchimp_connected || r.mailchimp_access_token || r.mailchimp_list_id || r.mailchimp_sync_live),
    copy: (clearedAt) => ({
      had_access_token: !!r.mailchimp_access_token,
      server_prefix: r.mailchimp_server_prefix ?? null,
      account_name: r.mailchimp_account_name ?? null,
      list_id: r.mailchimp_list_id ?? null,
      list_name: r.mailchimp_list_name ?? null,
      sync_live: r.mailchimp_sync_live ?? null,
      connected: r.mailchimp_connected ?? null,
      connected_at: r.mailchimp_connected_at ?? null,
      first_sync_at: r.mailchimp_first_sync_at ?? null,
      cleared_at: clearedAt,
    }),
  }
}

export async function clearMailchimpAccess(db: { from: (t: string) => any }, locationUuid: string, now: string) {
  return clearConnection(locationUuid, { db, now: () => new Date(now) })
}

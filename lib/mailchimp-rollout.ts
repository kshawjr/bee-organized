// lib/mailchimp-rollout.ts
//
// WHO MAY USE THE MAILCHIMP CONNECTION BEFORE ROLL-OUT (Kevin, 2026-11-27):
// "until roll-out, Settings > Connections > Mailchimp is greyed out with a
// 'Coming soon' label for every location except Test Location. Owners can't
// connect, choose a list, or start the set-up."
//
// One list, by the location's own id (locations.id), so a renamed location
// can never slip in. Everyone else — Chattanooga, and Orlando and Southwest
// Austin with their half-finished connections — sees the greyed card. Their
// connection rows are not touched: greying is on screen only.
//
// To roll out: add a location's id here (or retire this file and the two
// places that ask it: components/settings/ConnectionsPage.jsx and the
// CONNECTION_SECTIONS line in components/BeeHub.jsx).

//
// ROLL-OUT 1 (Kevin, 2026-12-10): Portland (whitney@), Palm Beach (ankur@) and
// Northwest Arkansas (tara@ — NOT tarag@, who is Central Denver and is not in
// this roll-out). Test Location stays. Ids checked against production that day.
export const MAILCHIMP_OPEN_LOCATIONS: Readonly<Record<string, string>> = {
  'a8fe17f6-fd16-4ed3-8730-550a65d69ad6': 'Test Location',
  '80ffb75d-44a9-4160-aee1-9919dd97de97': 'Portland',
  '1b62628f-e3be-4024-be2d-e8179f09f740': 'Palm Beach',
  'ca048441-2f72-4f61-9430-e6e7f5fb2b23': 'Northwest Arkansas',
}

export function mailchimpOpenFor(locationUuid: unknown): boolean {
  return typeof locationUuid === 'string' && Object.prototype.hasOwnProperty.call(MAILCHIMP_OPEN_LOCATIONS, locationUuid)
}

// The card's one line while it is greyed: what it WILL do, like the other
// roadmap cards.
export const MAILCHIMP_SOON_DESC = 'Keep your Mailchimp audience and your clients in step.'

// lib/zip-auto-route-limits.ts
// Kevin's two numbers for the FL-368 auto-route (12 Dec 2026). Their own file,
// with no imports, so the Slack card builder (pure) can say "over the 25 mile
// limit" without pulling in the database reads. Change them here, nowhere else.
export const AUTO_ROUTE_MAX_MILES = 25
export const AUTO_ROUTE_TIE_MILES = 1

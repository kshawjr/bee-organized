// lib/location-closed-status-hub-footprint.ts
// ─────────────────────────────────────────────────────────────
// FL-282 follow-up (Kevin, 2026-12-09): a closed location shows as Closed.
// components/BeeHub.jsx changed on purpose: a Closed entry in CRM_STATUS_CONF
// (header badge, location rows), the admin sheet's status picker (Closed
// lights up but is never picked by hand; a closed location's picker is
// locked), a Closed group in the location switcher, Closed counts on the two
// status count rows, the Settings pill tone, and the Close this location
// panel telling the sheet when Finish closing / Reopen changed the status.
// Older tests pin BeeHub.jsx by fingerprint. They take THIS change back out
// first, by these exact pieces — each must be present exactly once, and the
// file with all of them put back is byte for byte origin/main b874056. So ANY
// other change still fails them. It is taken out before the Mailchimp
// "Coming soon" change (mailchimp-coming-soon-hub-footprint.ts).
// Generated from the diff, last change first, so each piece is checked
// against the file as it stands when it is applied.
//
// [what is there now, what main had].
// ─────────────────────────────────────────────────────────────

export const LOCATION_CLOSED_STATUS_HUB_PIECES: [string, string][] = [
 [
  "            <Group label=\"Inactive\" locs={inactive} />\n            <Group label=\"Closed\" locs={closed} />\n            {allLocs.length===0&&<p style={{ padding:'1.5rem', textAlign:'center', color:'#b0c0bc', fontSize:'13px' }}>No locations found</p>}\n",
  "            <Group label=\"Inactive\" locs={inactive} />\n            {allLocs.length===0&&<p style={{ padding:'1.5rem', textAlign:'center', color:'#b0c0bc', fontSize:'13px' }}>No locations found</p>}\n"
 ],
 [
  "    const inactive   = allLocs.filter(l=>(locStatuses[l.id]||l.crmStatus)==='inactive')\n    const closed     = allLocs.filter(l=>(locStatuses[l.id]||l.crmStatus)==='closed')\n\n",
  "    const inactive   = allLocs.filter(l=>(locStatuses[l.id]||l.crmStatus)==='inactive')\n\n"
 ],
 [
  "                { icon:'⏸',  label:'Inactive',    value:inactiveCount,   color:'#8a9e9a' },\n                { icon:'🔒', label:'Closed',      value:closedCount,     color:'#54544F' },\n              ].map(s=>(\n",
  "                { icon:'⏸',  label:'Inactive',    value:inactiveCount,   color:'#8a9e9a' },\n              ].map(s=>(\n"
 ],
 [
  "          {adminTab==='locations' && (\n            <div style={{ display:'grid', gridTemplateColumns:'repeat(5,1fr)', gap:'6px', marginTop:'12px' }}>\n              {[\n",
  "          {adminTab==='locations' && (\n            <div style={{ display:'grid', gridTemplateColumns:'repeat(4,1fr)', gap:'6px', marginTop:'12px' }}>\n              {[\n"
 ],
 [
  "  const inactiveCount  = locations.filter(l=>l.crmStatus==='inactive').length\n  const closedCount    = locations.filter(l=>l.crmStatus==='closed').length\n  const jobberConnected = locations.filter(l=>l.jobberConnected).length\n",
  "  const inactiveCount  = locations.filter(l=>l.crmStatus==='inactive').length\n  const jobberConnected = locations.filter(l=>l.jobberConnected).length\n"
 ],
 [
  "                { label:'Inactive',   value:byStatus.inactive,   color:'#8a9e9a', icon:'⏸',  filter:'inactive'   },\n                { label:'Closed',     value:byStatus.closed,     color:'#54544F', icon:'🔒', filter:'closed'     },\n              ].map(s => (\n",
  "                { label:'Inactive',   value:byStatus.inactive,   color:'#8a9e9a', icon:'⏸',  filter:'inactive'   },\n              ].map(s => (\n"
 ],
 [
  "          <div style={{ padding:'16px 20px' }}>\n            <div style={{ display:'grid', gridTemplateColumns:'repeat(5,1fr)', gap:'8px', marginBottom:'14px' }}>\n              {[\n",
  "          <div style={{ padding:'16px 20px' }}>\n            <div style={{ display:'grid', gridTemplateColumns:'repeat(4,1fr)', gap:'8px', marginBottom:'14px' }}>\n              {[\n"
 ],
 [
  "    else if (s === 'inactive') byStatus.inactive++\n    else if (s === 'closed') byStatus.closed++\n  })\n",
  "    else if (s === 'inactive') byStatus.inactive++\n  })\n"
 ],
 [
  "\n  const byStatus = { active: 0, onboarding: 0, pastdue: 0, inactive: 0, closed: 0 }\n  locations.forEach(l => {\n",
  "\n  const byStatus = { active: 0, onboarding: 0, pastdue: 0, inactive: 0 }\n  locations.forEach(l => {\n"
 ],
 [
  "            </div>\n            {currentLoc.crmStatus==='closed' && (\n              <p style={{ fontSize:'11px', color:'#54544F', marginTop:'6px' }}>Closed by Finish closing. To open it again, use Reopen in Close this location.</p>\n            )}\n          </div>\n",
  "            </div>\n          </div>\n"
 ],
 [
  "                  {conf.icon}<br/>{conf.label}\n                </button>\n                )\n              })}\n            </div>\n          </div>\n",
  "                  {conf.icon}<br/>{conf.label}\n                </button>\n              ))}\n            </div>\n          </div>\n"
 ],
 [
  "            <div style={{ display:'flex', gap:'6px' }}>\n              {Object.entries(CRM_STATUS_CONF).map(([key,conf])=>{\n                const isClosedLoc = currentLoc.crmStatus==='closed'\n                const locked = key==='closed' || isClosedLoc\n                return (\n                <button key={key} className=\"bee-small-action\" onClick={()=>{ if (!locked) changeStatus(key) }} disabled={locked} aria-pressed={currentLoc.crmStatus===key}\n                  title={key==='closed' ? 'Set by Finish closing in “Close this location”' : isClosedLoc ? 'This location is closed. Reopen it in “Close this location”' : undefined}\n                  style={{ flex:1, minWidth:0, padding:'8px 2px', borderRadius:'8px', cursor:locked?'default':'pointer', border:`1.5px solid ${currentLoc.crmStatus===key?conf.color:'rgba(0,0,0,0.08)'}`, background:currentLoc.crmStatus===key?conf.bg:'white', fontSize:'11px', fontFamily:'inherit', fontWeight:currentLoc.crmStatus===key?700:400, color:currentLoc.crmStatus===key?conf.color:'#8a9e9a', textAlign:'center', opacity:locked&&currentLoc.crmStatus!==key?0.55:1 }}>\n                  {conf.icon}<br/>{conf.label}\n",
  "            <div style={{ display:'flex', gap:'6px' }}>\n              {Object.entries(CRM_STATUS_CONF).map(([key,conf])=>(\n                <button key={key} onClick={()=>changeStatus(key)}\n                  style={{ flex:1, padding:'8px 4px', borderRadius:'8px', cursor:'pointer', border:`1.5px solid ${currentLoc.crmStatus===key?conf.color:'rgba(0,0,0,0.08)'}`, background:currentLoc.crmStatus===key?conf.bg:'white', fontSize:'11px', fontFamily:'inherit', fontWeight:currentLoc.crmStatus===key?700:400, color:currentLoc.crmStatus===key?conf.color:'#8a9e9a', textAlign:'center' }}>\n                  {conf.icon}<br/>{conf.label}\n"
 ],
 [
  "            <p style={{ fontSize:'10px', fontWeight:700, color:'#8a9e9a', textTransform:'uppercase', letterSpacing:'0.5px', marginBottom:'6px' }}>Location Status</p>\n            {/* FL-282: Closed lights up for a closed location but is never\n                picked here — only Finish closing closes, only Reopen reopens\n                (both below, in Close this location). While closed, the other\n                choices are locked too. */}\n            <div style={{ display:'flex', gap:'6px' }}>\n",
  "            <p style={{ fontSize:'10px', fontWeight:700, color:'#8a9e9a', textTransform:'uppercase', letterSpacing:'0.5px', marginBottom:'6px' }}>Location Status</p>\n            <div style={{ display:'flex', gap:'6px' }}>\n"
 ],
 [
  "              anyone else; the routes refuse them too). Dry run first. */}\n          <LocationClosePanel locationId={currentLoc.id} role={role}\n            onLifecycleChange={(lifecycle)=>{\n              // Finish closing / Reopen changed lifecycle_status: repaint the\n              // badge and picker now, then repull server data.\n              const nextFields = { lifecycle_status:lifecycle, crmStatus: lifecycle==='closed' ? 'closed' : lifecycle==='onboarding' ? 'onboarding' : 'active' }\n              setCurrentLoc(prev=>({ ...prev, ...nextFields }))\n              onLocationUpdate && onLocationUpdate(currentLoc.id, nextFields)\n              router.refresh()\n            }} />\n\n",
  "              anyone else; the routes refuse them too). Dry run first. */}\n          <LocationClosePanel locationId={currentLoc.id} role={role} />\n\n"
 ],
 [
  "  inactive:   { label:'Inactive',   icon:'⏸',  color:'#8a9e9a', bg:'rgba(138,158,154,0.08)', border:'rgba(138,158,154,0.2)' },\n  // FL-282: lifecycle_status 'closed', set only by Finish closing (admin sheet\n  // → Close this location). Never picked by hand in the status picker.\n  closed:     { label:'Closed',     icon:'🔒', color:'#54544F', bg:'rgba(84,84,79,0.08)',    border:'rgba(84,84,79,0.25)'   },\n}\n",
  "  inactive:   { label:'Inactive',   icon:'⏸',  color:'#8a9e9a', bg:'rgba(138,158,154,0.08)', border:'rgba(138,158,154,0.2)' },\n}\n"
 ],
 [
  "                const status = settings.location.crmStatus||'active'\n                return <SUI.Pill data-location-status={status} tone={status==='active' ? 'ok' : (status==='inactive' || status==='closed') ? 'quiet' : 'warn'}>{status==='active' && <SUI.IconCircleCheck size={12} />}{CRM_STATUS_CONF[status].label}</SUI.Pill>\n              })()}>\n",
  "                const status = settings.location.crmStatus||'active'\n                return <SUI.Pill data-location-status={status} tone={status==='active' ? 'ok' : status==='inactive' ? 'quiet' : 'warn'}>{status==='active' && <SUI.IconCircleCheck size={12} />}{CRM_STATUS_CONF[status].label}</SUI.Pill>\n              })()}>\n"
 ]
]

/** BeeHub.jsx with the Closed status change taken back out. Throws if a piece is missing or doubled. */
export function withoutLocationClosedStatus(src: string): string {
  let s = src
  for (const [piece, back] of LOCATION_CLOSED_STATUS_HUB_PIECES) {
    const n = s.split(piece).length - 1
    if (n !== 1) throw new Error(`BeeHub.jsx: a Closed status piece ${JSON.stringify(piece.slice(0, 60))} appears ${n} times, expected 1`)
    s = s.split(piece).join(back)
  }
  return s
}

// The same change in app/_hub-page.tsx: 'closed' is mapped to its own status
// instead of falling through to 'active'. [what is there now, what main had].
export const LOCATION_CLOSED_STATUS_PAGE_PIECE: [string, string] = [
  "      // 'closed' (FL-282, set only by Finish closing) wins over everything:\n      // it used to fall through to 'active', so a closed location (Reno,\n      // since 30 Oct 2026) read as Active in the admin sheet and lists.\n      const crmStatus =\n        lifecycle === 'closed'                ? 'closed'\n        : lifecycle === 'onboarding'          ? 'onboarding'\n",
  "      const crmStatus =\n        lifecycle === 'onboarding'            ? 'onboarding'\n",
]

/** app/_hub-page.tsx with the Closed status mapping taken back out. Throws if the piece is missing or doubled. */
export function withoutHubPageClosedStatus(src: string): string {
  const [piece, back] = LOCATION_CLOSED_STATUS_PAGE_PIECE
  const n = src.split(piece).length - 1
  if (n !== 1) throw new Error(`app/_hub-page.tsx: the Closed status piece appears ${n} times, expected 1`)
  return src.split(piece).join(back)
}

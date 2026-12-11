// lib/network/network-unlock-footprint.ts
//
// THE NETWORK UNLOCK, TAKEN BACK OUT (Kevin, 2026-12-11). The fingerprint
// tests that pin a file "as it was at <commit>" call withoutNetworkUnlock
// first, so this deliberate change passes them and anything else still fails.
// Each pair is [as it is now, as it was at 4a91ff8], with a line either side
// so a removed line has an anchor. A pair that is not found exactly once
// leaves the text alone, so a later edit to these lines fails the pin.
// lib/network/access.ts is not here: it was rewritten, and its pins were
// refreshed on purpose instead.

export const NETWORK_UNLOCK_PAIRS: Record<string, Array<[string, string]>> = {
  "app/_hub-page.tsx": [
    [
      "import BeeHub from '@/components/BeeHub'\nimport { loadNetworkUnlockById } from '@/lib/network/access'\n",
      "import BeeHub from '@/components/BeeHub'\n"
    ],
    [
      "\n    // Network & Nurture unlock (lib/network/access.ts): the two dates the\n    // menu's gate reads. Own error-tolerant read: network_unlocked_at may not\n    // be migrated yet, and a failure reads as locked, never as a broken page.\n    const currentNetworkUnlock = (await loadNetworkUnlockById(supabase, [hubUser.location_id]))[hubUser.location_id] || null\n\n    if (locRow) {",
      "\n    if (locRow) {"
    ],
    [
      "        mailchimp_list_name: locRow.mailchimp_list_name || null,\n        networkUnlock: currentNetworkUnlock,\n        payment_source: locRow.payment_source || 'none',",
      "        mailchimp_list_name: locRow.mailchimp_list_name || null,\n        payment_source: locRow.payment_source || 'none',"
    ],
    [
      "    }\n\n    // Network & Nurture unlock per location, for view-as (lib/network/access.ts).\n    const networkUnlockById = await loadNetworkUnlockById(supabaseService)\n",
      "    }\n"
    ],
    [
      "        jobberConnected: !!row.jobber_account_id,\n        networkUnlock: networkUnlockById[row.id] || null,\n        jobberAccountId: row.jobber_account_id || null,",
      "        jobberConnected: !!row.jobber_account_id,\n        jobberAccountId: row.jobber_account_id || null,"
    ]
  ],
  "app/api/network/contacts/[id]/route.ts": [
    [
      "// WHO MAY CALL IT: the same one rule as the list, lib/network/access.ts —\n// the Network gate. Everyone it refuses gets 403 before anything is read.\n//",
      "// WHO MAY CALL IT: the same one rule as the list, lib/network/access.ts —\n// super admins only, for now. Everyone else gets 403 before anything is read.\n//"
    ],
    [
      "import { readOnlyWriteBlock } from '@/lib/read-only-access'\nimport { callerMaySeeNewNetwork } from '@/lib/network/access'\nimport { mayReadNetworkLocation, networkWriteVerdict, READ_ONLY_ANSWER } from '@/lib/network/route-access'",
      "import { readOnlyWriteBlock } from '@/lib/read-only-access'\nimport { maySeeNewNetwork } from '@/lib/network/access'\nimport { mayReadNetworkLocation, networkWriteVerdict, READ_ONLY_ANSWER } from '@/lib/network/route-access'"
    ],
    [
      "  if (!caller) return { caller: null, refuse: NextResponse.json({ error: 'unauthorized' }, { status: 401 }) }\n  if (!(await callerMaySeeNewNetwork(caller, supabaseService))) return { caller: null, refuse: NextResponse.json({ error: 'forbidden' }, { status: 403 }) }\n  return { caller, refuse: null }",
      "  if (!caller) return { caller: null, refuse: NextResponse.json({ error: 'unauthorized' }, { status: 401 }) }\n  if (!maySeeNewNetwork(caller.role)) return { caller: null, refuse: NextResponse.json({ error: 'forbidden' }, { status: 403 }) }\n  return { caller, refuse: null }"
    ]
  ],
  "app/api/network/contacts/[id]/sequences/route.ts": [
    [
      "import { readOnlyWriteBlock } from '@/lib/read-only-access'\nimport { callerMaySeeNewNetwork } from '@/lib/network/access'\nimport { mayReadNetworkLocation, networkWriteVerdict, READ_ONLY_ANSWER } from '@/lib/network/route-access'",
      "import { readOnlyWriteBlock } from '@/lib/read-only-access'\nimport { maySeeNewNetwork } from '@/lib/network/access'\nimport { mayReadNetworkLocation, networkWriteVerdict, READ_ONLY_ANSWER } from '@/lib/network/route-access'"
    ],
    [
      "  if (!caller) return { caller: null, refuse: NextResponse.json({ error: 'unauthorized' }, { status: 401 }) }\n  if (!(await callerMaySeeNewNetwork(caller, supabaseService))) return { caller: null, refuse: NextResponse.json({ error: 'forbidden' }, { status: 403 }) }\n  return { caller, refuse: null }",
      "  if (!caller) return { caller: null, refuse: NextResponse.json({ error: 'unauthorized' }, { status: 401 }) }\n  if (!maySeeNewNetwork(caller.role)) return { caller: null, refuse: NextResponse.json({ error: 'forbidden' }, { status: 403 }) }\n  return { caller, refuse: null }"
    ]
  ],
  "app/api/network/contacts/bulk/route.ts": [
    [
      "//\n// WHO MAY CALL IT: the Network gate (lib/network/access.ts), the\n// same rule as the rest of the new Network. Everyone else: 403, nothing read.",
      "//\n// WHO MAY CALL IT: super admins only, for now (lib/network/access.ts), the\n// same rule as the rest of the new Network. Everyone else: 403, nothing read."
    ],
    [
      "import { readOnlyWriteBlock } from '@/lib/read-only-access'\nimport { callerMaySeeNewNetwork } from '@/lib/network/access'\nimport { networkWriteVerdict, READ_ONLY_ANSWER } from '@/lib/network/route-access'",
      "import { readOnlyWriteBlock } from '@/lib/read-only-access'\nimport { maySeeNewNetwork } from '@/lib/network/access'\nimport { networkWriteVerdict, READ_ONLY_ANSWER } from '@/lib/network/route-access'"
    ],
    [
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!(await callerMaySeeNewNetwork(caller, supabaseService))) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n",
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!maySeeNewNetwork(caller.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n"
    ]
  ],
  "app/api/network/contacts/route.ts": [
    [
      "// WHO MAY CALL IT: the same one rule as the list and the sheet,\n// lib/network/access.ts — the Network gate. Everyone else gets 403\n// before anything is read.",
      "// WHO MAY CALL IT: the same one rule as the list and the sheet,\n// lib/network/access.ts — super admins only, for now. Everyone else gets 403\n// before anything is read."
    ],
    [
      "import { readOnlyWriteBlock } from '@/lib/read-only-access'\nimport { callerMaySeeNewNetwork } from '@/lib/network/access'\nimport { networkWriteVerdict, READ_ONLY_ANSWER } from '@/lib/network/route-access'",
      "import { readOnlyWriteBlock } from '@/lib/read-only-access'\nimport { maySeeNewNetwork } from '@/lib/network/access'\nimport { networkWriteVerdict, READ_ONLY_ANSWER } from '@/lib/network/route-access'"
    ],
    [
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!(await callerMaySeeNewNetwork(caller, supabaseService))) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n",
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!maySeeNewNetwork(caller.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n"
    ]
  ],
  "app/api/network/counts/route.ts": [
    [
      "import { loadCaller } from '@/lib/crm'\nimport { callerMaySeeNewNetwork } from '@/lib/network/access'\nimport { mayReadNetworkLocation, maySeeAllNetworkLocations } from '@/lib/network/route-access'",
      "import { loadCaller } from '@/lib/crm'\nimport { maySeeNewNetwork } from '@/lib/network/access'\nimport { mayReadNetworkLocation, maySeeAllNetworkLocations } from '@/lib/network/route-access'"
    ],
    [
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!(await callerMaySeeNewNetwork(caller, supabaseService))) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n",
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!maySeeNewNetwork(caller.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n"
    ]
  ],
  "app/api/network/import/route.ts": [
    [
      "//\n// WHO MAY CALL IT: the Network gate (lib/network/access.ts), the\n// same rule as the rest of the new Network. Everyone else: 403, nothing read.",
      "//\n// WHO MAY CALL IT: super admins only, for now (lib/network/access.ts), the\n// same rule as the rest of the new Network. Everyone else: 403, nothing read."
    ],
    [
      "import { readOnlyWriteBlock } from '@/lib/read-only-access'\nimport { callerMaySeeNewNetwork } from '@/lib/network/access'\nimport { mayReadNetworkLocation, networkWriteVerdict, READ_ONLY_ANSWER } from '@/lib/network/route-access'",
      "import { readOnlyWriteBlock } from '@/lib/read-only-access'\nimport { maySeeNewNetwork } from '@/lib/network/access'\nimport { mayReadNetworkLocation, networkWriteVerdict, READ_ONLY_ANSWER } from '@/lib/network/route-access'"
    ],
    [
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!(await callerMaySeeNewNetwork(caller, supabaseService))) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n  const locationId = request.nextUrl.searchParams.get('location_id') || ''",
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!maySeeNewNetwork(caller.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n  const locationId = request.nextUrl.searchParams.get('location_id') || ''"
    ],
    [
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!(await callerMaySeeNewNetwork(caller, supabaseService))) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n",
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!maySeeNewNetwork(caller.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n"
    ]
  ],
  "app/api/network/list/route.ts": [
    [
      "//\n// WHO MAY CALL IT: the Network gate (lib/network/access.ts) — super admins\n// and corporate everywhere, everyone else once their own location has\n// unlocked Network. The menu asks the same rule. Anyone it refuses gets 403,\n// so a greyed viewer cannot read the list through the address bar either.\n// Then lib/network/route-access.ts keeps an owner inside their own location.\n//",
      "//\n// WHO MAY CALL IT: super admins only, for now. The new list is being built\n// behind the grey: every other role still sees Network closed, and this route\n// answers them 403, so the new columns cannot be read by an owner through the\n// address bar either. Later slices open it role by role; that is a change to\n// lib/network/access.ts and nowhere else.\n//"
    ],
    [
      "import { loadCaller } from '@/lib/crm'\nimport { callerMaySeeNewNetwork } from '@/lib/network/access'\nimport { mayReadNetworkLocation, maySeeAllNetworkLocations } from '@/lib/network/route-access'",
      "import { loadCaller } from '@/lib/crm'\nimport { maySeeNewNetwork } from '@/lib/network/access'\nimport { mayReadNetworkLocation, maySeeAllNetworkLocations } from '@/lib/network/route-access'"
    ],
    [
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!(await callerMaySeeNewNetwork(caller, supabaseService))) {\n    return NextResponse.json({ error: 'forbidden' }, { status: 403 })",
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!maySeeNewNetwork(caller.role)) {\n    return NextResponse.json({ error: 'forbidden' }, { status: 403 })"
    ]
  ],
  "app/api/network/nurturing/[id]/follow-up/route.ts": [
    [
      "// to add the two Nurturing checks the shared route does not make:\n//   · the Network gate (lib/network/access.ts), and\n//   · never for someone who said no to marketing (saidNoToMarketing), with no",
      "// to add the two Nurturing checks the shared route does not make:\n//   · super admins only (lib/network/access.ts), and\n//   · never for someone who said no to marketing (saidNoToMarketing), with no"
    ],
    [
      "import { loadCaller } from '@/lib/crm'\nimport { callerMaySeeNewNetwork } from '@/lib/network/access'\nimport { mayRemindNetworkLocation } from '@/lib/network/route-access'",
      "import { loadCaller } from '@/lib/crm'\nimport { maySeeNewNetwork } from '@/lib/network/access'\nimport { mayRemindNetworkLocation } from '@/lib/network/route-access'"
    ],
    [
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!(await callerMaySeeNewNetwork(caller, supabaseService))) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n  const id = (await params)?.id || ''",
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!maySeeNewNetwork(caller.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n  const id = (await params)?.id || ''"
    ]
  ],
  "app/api/network/nurturing/[id]/route.ts": [
    [
      "//\n// The Network gate (lib/network/access.ts), the same as the list.\n",
      "//\n// Super admins only, the same gate as the list.\n"
    ],
    [
      "import { loadCaller } from '@/lib/crm'\nimport { callerMaySeeNewNetwork } from '@/lib/network/access'\nimport { mayReadNetworkLocation } from '@/lib/network/route-access'",
      "import { loadCaller } from '@/lib/crm'\nimport { maySeeNewNetwork } from '@/lib/network/access'\nimport { mayReadNetworkLocation } from '@/lib/network/route-access'"
    ],
    [
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!(await callerMaySeeNewNetwork(caller, supabaseService))) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n  const id = (await params)?.id || ''",
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!maySeeNewNetwork(caller.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n  const id = (await params)?.id || ''"
    ]
  ],
  "app/api/network/nurturing/add/route.ts": [
    [
      "// here: the hourly adds send them unless the icon was greyed.\n// Same gate as every Nurturing route (lib/network/access.ts).\n",
      "// here: the hourly adds send them unless the icon was greyed.\n// Same gate as every Nurturing route: super admins only today.\n"
    ],
    [
      "import { loadCaller } from '@/lib/crm'\nimport { callerMaySeeNewNetwork } from '@/lib/network/access'\nimport { readOnlyWriteBlock } from '@/lib/read-only-access'",
      "import { loadCaller } from '@/lib/crm'\nimport { maySeeNewNetwork } from '@/lib/network/access'\nimport { readOnlyWriteBlock } from '@/lib/read-only-access'"
    ],
    [
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!(await callerMaySeeNewNetwork(caller, supabaseService))) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n  let body: any",
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!maySeeNewNetwork(caller.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n  let body: any"
    ]
  ],
  "app/api/network/nurturing/bulk/route.ts": [
    [
      "//\n// The Network gate (lib/network/access.ts). Writes lead_tags and nothing\n// else; it sends no email (nothing that sends is imported here).",
      "//\n// Super admins only (lib/network/access.ts). Writes lead_tags and nothing\n// else; it sends no email (nothing that sends is imported here)."
    ],
    [
      "import { loadCaller } from '@/lib/crm'\nimport { callerMaySeeNewNetwork } from '@/lib/network/access'\nimport { readOnlyWriteBlock } from '@/lib/read-only-access'",
      "import { loadCaller } from '@/lib/crm'\nimport { maySeeNewNetwork } from '@/lib/network/access'\nimport { readOnlyWriteBlock } from '@/lib/read-only-access'"
    ],
    [
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!(await callerMaySeeNewNetwork(caller, supabaseService))) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n",
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!maySeeNewNetwork(caller.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n"
    ]
  ],
  "app/api/network/nurturing/route.ts": [
    [
      "//\n// WHO MAY CALL IT: the Network gate (lib/network/access.ts), the same gate\n// as the new Network list. Everyone else gets 403.",
      "//\n// WHO MAY CALL IT: super admins only (lib/network/access.ts), the same gate\n// as the new Network list. Everyone else gets 403."
    ],
    [
      "import { loadCaller } from '@/lib/crm'\nimport { callerMaySeeNewNetwork } from '@/lib/network/access'\nimport { mayReadNetworkLocation } from '@/lib/network/route-access'",
      "import { loadCaller } from '@/lib/crm'\nimport { maySeeNewNetwork } from '@/lib/network/access'\nimport { mayReadNetworkLocation } from '@/lib/network/route-access'"
    ],
    [
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!(await callerMaySeeNewNetwork(caller, supabaseService))) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n",
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!maySeeNewNetwork(caller.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n"
    ]
  ],
  "app/api/network/overview/route.ts": [
    [
      "import { loadCaller } from '@/lib/crm'\nimport { callerMaySeeNewNetwork } from '@/lib/network/access'\nimport { maySeeAllNetworkLocations } from '@/lib/network/route-access'",
      "import { loadCaller } from '@/lib/crm'\nimport { maySeeNewNetwork } from '@/lib/network/access'\nimport { maySeeAllNetworkLocations } from '@/lib/network/route-access'"
    ],
    [
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!(await callerMaySeeNewNetwork(caller, supabaseService))) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n  // Every location's numbers: never for an owner, manager or lite user.",
      "  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })\n  if (!maySeeNewNetwork(caller.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 })\n  // Every location's numbers: never for an owner, manager or lite user."
    ]
  ],
  "components/BeeHub.jsx": [
    [
      "  // setting up may open only Home, Back Office and Help.\n  // THE ONE EXCEPTION: Network & Nurture opens for a viewer\n  // lib/network/access.ts says yes to — super admins and corporate\n  // everywhere; everyone else once their OWN location has unlocked it (its\n  // first Mailchimp sync finished; it never locks again). The server's 13\n  // Network routes ask the same rule. `role` is the role being ACTED as and\n  // networkLoc the location being acted at, so view-as shows what that person\n  // sees: a real sign-in's own location (currentLocation), else the viewed\n  // user's location (franchiseLoc). No location at all reads as locked, so a\n  // seat with no location never lands on an \"All locations\" Network the\n  // server would refuse. closedFor() is the only thing the menu and the page\n  // ask; CLOSED_NAV itself is unchanged.\n  const networkLoc = currentLocation || franchiseLoc || null\n  const networkOpen = maySeeNewNetwork(role, networkLoc?.networkUnlock)\n  const closedFor = key => (key === 'partners' && networkOpen ? null : (CLOSED_NAV[key] || null))",
      "  // setting up may open only Home, Back Office and Help.\n  // THE ONE EXCEPTION (Network & Nurture redesign, slice 3): the new Network\n  // list is being built behind the grey. A viewer lib/network/access.ts says\n  // yes to (super admins, acting as themselves) gets the new list; for every\n  // other role, and for a super admin viewing as someone else, Network is\n  // closed exactly as above. `role` is the role being ACTED as, so view-as\n  // shows what that person sees. closedFor() is the only thing the menu and\n  // the page ask; CLOSED_NAV itself is unchanged.\n  const networkOpen = maySeeNewNetwork(role)\n  const closedFor = key => (key === 'partners' && networkOpen ? null : (CLOSED_NAV[key] || null))"
    ],
    [
      "            the record lenses do — never for a franchise user. */}\n        <PartnersScreen onNavigate={nav} partners={partners} setPartners={setPartners} companies={companies} setCompanies={setCompanies} locFilter={locFilter} isElevated={isElevated} people={people} initialSelected={globalSelectedPartner} onInitialSelectedConsumed={()=>setGlobalSelectedPartner(null)} onAddToHive={(partner)=>{ addPersonFromPartner(partner); nav('hive') }} readOnly={role==='franchise' && isReadOnlyFranchiseRole(franchiseRole)} setToast={setToast} locationRequired={!!initialAllOverview} onOpenLocationPicker={()=>setShowLocPicker(true)} networkTruncated={!!initialNetworkTruncated} initialTagId={networkTagIntent} onInitialTagConsumed={()=>setNetworkTagIntent(null)} newList={networkOpen} locationName={selectedLoc?.name || currentLocation?.name || ''} onOpenClient={(id)=>openReminderRecord({ record_type:'lead', lead_id:id })} startOnNurturing={nurturingIntent} onStartConsumed={()=>setNurturingIntent(false)} />\n        {toast && <InlineToast {...toast} />}",
      "            the record lenses do — never for a franchise user. */}\n        <PartnersScreen onNavigate={nav} partners={partners} setPartners={setPartners} companies={companies} setCompanies={setCompanies} locFilter={locFilter} isElevated={isElevated} people={people} initialSelected={globalSelectedPartner} onInitialSelectedConsumed={()=>setGlobalSelectedPartner(null)} onAddToHive={(partner)=>{ addPersonFromPartner(partner); nav('hive') }} readOnly={role==='franchise' && isReadOnlyFranchiseRole(franchiseRole)} setToast={setToast} locationRequired={!!initialAllOverview} onOpenLocationPicker={()=>setShowLocPicker(true)} networkTruncated={!!initialNetworkTruncated} initialTagId={networkTagIntent} onInitialTagConsumed={()=>setNetworkTagIntent(null)} newList={networkOpen} locationName={selectedLoc?.name || ''} onOpenClient={(id)=>openReminderRecord({ record_type:'lead', lead_id:id })} startOnNurturing={nurturingIntent} onStartConsumed={()=>setNurturingIntent(false)} />\n        {toast && <InlineToast {...toast} />}"
    ]
  ],
  "components/network/ImportDialog.jsx": [
    [
      "      if (res.ok && json.ok) { setDone(json); if (json.added > 0) onImported(json.added) }\n      else if (json?.reason === 'partly_saved') setRefusal('Something went wrong part way, and some of these contacts may already be in. Close this box and look at your list before trying again, so nobody is added twice. If it happens again, tell us under Help.')\n      else setRefusal(json?.reason === 'not_saved' ? 'That import did not go in. Nothing was added. Try again in a minute.' : (IMPORT_REFUSAL_WORDS[json?.reason] || NOT_SENT))",
      "      if (res.ok && json.ok) { setDone(json); if (json.added > 0) onImported(json.added) }\n      else if (json?.reason === 'partly_saved') setRefusal('Something went wrong part way and not everything could be taken back out. Please tell Kevin before trying again, so nobody is added twice.')\n      else setRefusal(json?.reason === 'not_saved' ? 'That import did not go in. Nothing was added. Try again in a minute.' : (IMPORT_REFUSAL_WORDS[json?.reason] || NOT_SENT))"
    ]
  ],
  "components/network/NetworkListScreen.jsx": [
    [
      "[data-network-ui] .nw-lede{font-family:${FONT.body};font-size:14px;line-height:1.6;color:${T.mutedFg};margin:6px 0 0}\n[data-network-ui] .nw-toolbar{margin-top:20px}",
      "[data-network-ui] .nw-lede{font-family:${FONT.body};font-size:14px;line-height:1.6;color:${T.mutedFg};margin:6px 0 0}\n[data-network-ui] .nw-preview{display:inline-flex;align-items:center;gap:6px;margin-top:12px;padding:5px 10px;border:1px dashed ${T.input};border-radius:999px;font-size:12px!important;color:${T.mutedFg};background:${T.card}}\n[data-network-ui] .nw-toolbar{margin-top:20px}"
    ],
    [
      "        <p className=\"nw-lede\">Everyone who isn&rsquo;t a client: who sends you work, who you recommend, and who you are still figuring out.</p>\n",
      "        <p className=\"nw-lede\">Everyone who isn&rsquo;t a client: who sends you work, who you recommend, and who you are still figuring out.</p>\n        <span className=\"nw-preview\" data-preview-note>Preview. Only super admins can see this; owners still see Network closed.</span>\n"
    ]
  ],
  "components/network/NurturingScreen.jsx": [
    [
      "[data-nurture-ui] .nn-lede{font-family:${FONT.body};font-size:14px;line-height:1.6;color:${T.mutedFg};margin:6px 0 0}\n[data-nurture-ui] .nn-band{display:flex;flex-wrap:wrap;gap:8px;margin-top:18px}",
      "[data-nurture-ui] .nn-lede{font-family:${FONT.body};font-size:14px;line-height:1.6;color:${T.mutedFg};margin:6px 0 0}\n[data-nurture-ui] .nn-preview{display:inline-flex;align-items:center;gap:6px;margin-top:12px;padding:5px 10px;border:1px dashed ${T.input};border-radius:999px;font-size:12px!important;color:${T.mutedFg};background:${T.card}}\n[data-nurture-ui] .nn-band{display:flex;flex-wrap:wrap;gap:8px;margin-top:18px}"
    ],
    [
      "        <p className=\"nn-lede\" data-lede>Everyone with nothing in play right now: no open card, no job under way, no quote waiting for an answer and no assessment booked. They come and go on their own.</p>\n",
      "        <p className=\"nn-lede\" data-lede>Everyone with nothing in play right now: no open card, no job under way, no quote waiting for an answer and no assessment booked. They come and go on their own.</p>\n        <span className=\"nn-preview\" data-preview-note>Preview. Only super admins can see this; owners still see Network closed.</span>\n"
    ]
  ]
}

export function withoutNetworkUnlock(path: string, text: string): string {
  const pairs = NETWORK_UNLOCK_PAIRS[path]
  if (!pairs) return text
  let t = text
  for (const [now, was] of pairs) {
    if (t.split(now).length !== 2) return text
    t = t.replace(now, () => was)
  }
  return t
}

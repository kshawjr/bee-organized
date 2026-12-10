// lib/location-close-batch-deps.ts
// ─────────────────────────────────────────────────────────────
// The live calls the review's batches make, kept out of
// lib/location-close-batch so its tests never load the senders.
// ─────────────────────────────────────────────────────────────

import { supabaseService } from '@/lib/supabase-service'
import { stopActiveDripsForLead, startDripForLead, type DripStopReason } from '@/lib/drip-lifecycle'
import { cancelStageEmails } from '@/lib/stage-emails'
import { cancelPendingWelcomeEmail } from '@/lib/welcome-email'
import { locationHasOperationalStaff } from '@/lib/notification-recipients'
import { broadcastLeadMoved } from '@/lib/realtime-broadcast'
import { sendHandoverEmail } from '@/lib/close-handover-email'
import type { BatchDeps } from '@/lib/location-close-batch'

// Start the receiving location's drip and confirm a live row exists — the
// same start, verify, and same-sequence restart lib/lead-transfer does: two
// locations on the shared master sequence resolve to the SAME drip path, so
// the start collides with the row just stopped and leaves nothing running.
async function startDrip(leadId: string, destId: string): Promise<{ enrolled: boolean; reason?: string }> {
  const enrol = await startDripForLead(leadId, destId)
  const active = async () => (await supabaseService
    .from('lead_drip_progress').select('id').eq('lead_id', leadId)
    .is('stopped_at', null).is('completed_at', null).limit(1).maybeSingle()).data
  if (await active()) return { enrolled: true }
  if (enrol.enrolled) {
    const { error } = await supabaseService.from('lead_drip_progress').delete().eq('lead_id', leadId)
    if (error) return { enrolled: false, reason: `drip_reset_failed: ${error.message}` }
    await startDripForLead(leadId, destId)
    if (await active()) return { enrolled: true }
    return { enrolled: false, reason: 'not_enrolled_after_restart' }
  }
  return { enrolled: false, reason: enrol.reason }
}

export const liveBatchDeps: BatchDeps = {
  stopDrips: (leadId, reason) => stopActiveDripsForLead(leadId, reason as DripStopReason),
  cancelStageEmails: (leadId, reason) => cancelStageEmails({ leadId, reason: reason as any }),
  cancelWelcome: (leadId, reason) => cancelPendingWelcomeEmail(leadId, reason as any),
  startDrip,
  destinationStaffed: (destId) => locationHasOperationalStaff(destId),
  broadcastMoved: (p) => broadcastLeadMoved(p),
  sendHandover: ({ dest, from, people, baseUrl }) => sendHandoverEmail({ dest, from, people, baseUrl }),
}

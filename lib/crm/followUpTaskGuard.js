import Task from '@/models/automation/Task';

/**
 * Titles of the automatic "follow up with this new lead" tasks. Two systems create one:
 *  - CRM settings (autoCreateFollowUpTask)  -> "First follow-up: <name>"
 *  - the "Follow-up Reminder" automation rule -> "Follow up: <name>"
 * Both run for every new lead, so without a shared check each lead got two identical tasks.
 */
export const FOLLOW_UP_TASK_TITLE = /^(First follow-up:|Follow up:)/;

/** An open automatic follow-up task for this lead, or null. */
export async function findOpenFollowUpTask(businessId, leadId) {
  if (!businessId || !leadId) return null;
  return Task.findOne({
    businessId,
    leadId,
    status: { $in: ['pending', 'in_progress'] },
    title: { $regex: FOLLOW_UP_TASK_TITLE },
  }).select('_id title').lean();
}

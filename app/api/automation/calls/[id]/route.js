import { NextResponse } from 'next/server';
import mongoose from 'mongoose';
import { dbConnect } from '@/lib/mongodb';
import CallLog from '@/models/automation/CallLog';
import Lead from '@/models/automation/Lead';
import Task from '@/models/automation/Task';
import { withPlanAccess } from '@/lib/accessControl';
import { serverErrorMessage } from '@/lib/api/serverError';
import { resolveTaskScopeForUser } from '@/lib/crm/taskVisibility';
import { serializeCall, loadExotel, recordCallEvent } from '@/lib/telephony/callLog';
import { getCall, isFinalStatus } from '@/lib/telephony/exotel';

/**
 * One call.
 *   GET   → call details
 *   PATCH { notes?, outcome?, followUpAt? } → save what happened on the call; followUpAt creates a
 *         "Call back" task for the signed-in user (once per call — a second time moves its due date).
 * Agents can only see and edit their own calls.
 */
const bad = (error, status = 400) => NextResponse.json({ success: false, error }, { status });
const OUTCOMES = ['interested', 'not_interested', 'call_back', 'wrong_number', 'no_answer', 'other'];

async function loadCall(req, params) {
  const { id } = await params;
  if (!mongoose.isValidObjectId(id)) return null;
  const scope = await resolveTaskScopeForUser(req.user);
  const filter = { _id: id, businessId: req.user.businessId };
  if (scope.ownOnly) filter.userId = scope.userId;
  return CallLog.findOne(filter);
}

/**
 * If Exotel's StatusCallback hasn't arrived (unreachable webhook, local dev, outage), ask Exotel
 * for the call's current state — at most every 8 s per call, only for calls we placed.
 */
async function syncFromExotel(req, call) {
  if (!call.providerCallSid || isFinalStatus(call.status) || call.direction !== 'outbound') return call;
  if (call.lastEventAt && Date.now() - new Date(call.lastEventAt).getTime() < 8000) return call;
  const loaded = await loadExotel(req.user.businessId);
  if (!loaded?.ex?.enabled || !loaded.ex.apiKey) return call;
  await CallLog.updateOne({ _id: call._id }, { $set: { lastEventAt: new Date() } });
  const r = await getCall(loaded.ex, call.providerCallSid);
  if (!r.ok) return call;
  return (await recordCallEvent(loaded.business, loaded.ex, r.event, { callLogId: String(call._id) })) || call;
}

export const GET = withPlanAccess('integrations', async (req, { params }) => {
  try {
    await dbConnect();
    let call = await loadCall(req, params);
    if (!call) return bad('Call not found.', 404);
    call = await syncFromExotel(req, call);
    const lead = call.leadId ? await Lead.findOne({ _id: call.leadId, businessId: req.user.businessId }).select('name phone').lean() : null;
    return NextResponse.json({ success: true, data: serializeCall(call, { lead }) });
  } catch (error) {
    return bad(serverErrorMessage(error), 500);
  }
});

export const PATCH = withPlanAccess('integrations', async (req, { params }) => {
  try {
    await dbConnect();
    const call = await loadCall(req, params);
    if (!call) return bad('Call not found.', 404);
    const body = await req.json().catch(() => ({}));

    if (body.notes !== undefined) call.notes = String(body.notes || '').slice(0, 5000);
    if (body.outcome !== undefined) {
      if (body.outcome && !OUTCOMES.includes(body.outcome)) return bad('Unknown call outcome.');
      call.outcome = body.outcome || null;
    }

    const lead = call.leadId ? await Lead.findOne({ _id: call.leadId, businessId: req.user.businessId }).select('name phone').lean() : null;
    if (body.followUpAt) {
      const due = new Date(body.followUpAt);
      if (Number.isNaN(due.getTime())) return bad('Pick a valid follow-up time.');
      if (!lead) return bad('This call is not linked to a lead, so a follow-up task cannot be created.');
      if (call.followUpTaskId) {
        await Task.updateOne({ _id: call.followUpTaskId, businessId: req.user.businessId }, { $set: { dueDate: due, reminderAt: due, reminderSent: false } });
      } else {
        const task = await Task.create({
          businessId: req.user.businessId,
          leadId: lead._id,
          type: 'call',
          title: `Call back ${lead.name || lead.phone || 'lead'}`,
          description: call.notes || undefined,
          dueDate: due,
          reminderAt: due,
          assignedTo: req.user.userId,
          priority: 'medium',
        });
        call.followUpTaskId = task._id;
      }
      await Lead.updateOne({ _id: lead._id }, { $set: { nextFollowUpAt: due } }).catch(() => {});
    }

    await call.save();
    return NextResponse.json({ success: true, data: serializeCall(call, { lead }) });
  } catch (error) {
    return bad(serverErrorMessage(error), 500);
  }
});

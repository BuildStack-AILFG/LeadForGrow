import { NextResponse } from 'next/server';
import mongoose from 'mongoose';
import { dbConnect } from '@/lib/mongodb';
import CallLog from '@/models/automation/CallLog';
import Lead from '@/models/automation/Lead';
import User from '@/models/User';
import { withPlanAccess } from '@/lib/accessControl';
import { serverErrorMessage } from '@/lib/api/serverError';
import { resolveTaskScopeForUser } from '@/lib/crm/taskVisibility';
import { serializeCall, callViewFilter as viewFilter } from '@/lib/telephony/callLog';

/**
 * GET /api/automation/calls — call log.
 * Query: view=all|outgoing|incoming|missed, leadId, agentId, from, to (ISO dates), page, limit (≤100).
 * Agents (Sales Agent, Support, …) see only their own calls; owner/admin/manager see everything.
 * Also returns counts for the tabs.
 */
const id = (v) => new mongoose.Types.ObjectId(String(v));

export const GET = withPlanAccess('integrations', async (req) => {
  try {
    await dbConnect();
    const sp = new URL(req.url).searchParams;
    const businessId = id(req.user.businessId);
    const scope = await resolveTaskScopeForUser(req.user);

    const base = { businessId };
    if (scope.ownOnly) base.userId = scope.userId;
    if (sp.get('leadId') && mongoose.isValidObjectId(sp.get('leadId'))) base.leadId = id(sp.get('leadId'));
    if (!scope.ownOnly && sp.get('agentId') && mongoose.isValidObjectId(sp.get('agentId'))) base.userId = id(sp.get('agentId'));
    const range = {};
    if (sp.get('from') && !Number.isNaN(Date.parse(sp.get('from')))) range.$gte = new Date(sp.get('from'));
    if (sp.get('to') && !Number.isNaN(Date.parse(sp.get('to')))) range.$lte = new Date(sp.get('to'));
    if (Object.keys(range).length) base.createdAt = range;

    const limit = Math.min(100, Math.max(1, Number(sp.get('limit')) || 50));
    const page = Math.max(1, Number(sp.get('page')) || 1);
    const filter = { ...base, ...viewFilter(sp.get('view')) };

    const [rows, total, counts] = await Promise.all([
      CallLog.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      CallLog.countDocuments(filter),
      Promise.all(['all', 'outgoing', 'incoming', 'missed'].map((v) => CallLog.countDocuments({ ...base, ...viewFilter(v) }))),
    ]);

    const leadIds = [...new Set(rows.map((r) => r.leadId && String(r.leadId)).filter(Boolean))];
    const userIds = [...new Set(rows.map((r) => r.userId && String(r.userId)).filter(Boolean))];
    const [leads, users] = await Promise.all([
      leadIds.length ? Lead.find({ _id: { $in: leadIds }, businessId }).select('name phone').lean() : [],
      userIds.length ? User.find({ _id: { $in: userIds } }).select('name firstName lastName email').lean() : [],
    ]);
    const leadMap = new Map(leads.map((l) => [String(l._id), l]));
    const userMap = new Map(users.map((u) => [String(u._id), u]));

    return NextResponse.json({
      success: true,
      data: rows.map((r) => serializeCall(r, { lead: leadMap.get(String(r.leadId)), agent: userMap.get(String(r.userId)) })),
      pagination: { page, limit, total, hasMore: page * limit < total },
      counts: { all: counts[0], outgoing: counts[1], incoming: counts[2], missed: counts[3] },
      scope: { ownOnly: scope.ownOnly },
    });
  } catch (error) {
    return NextResponse.json({ success: false, error: serverErrorMessage(error) }, { status: 500 });
  }
});

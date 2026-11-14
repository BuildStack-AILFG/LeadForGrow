import { NextResponse } from 'next/server';
import mongoose from 'mongoose';
import { dbConnect } from '@/lib/mongodb';
import Lead from '@/models/automation/Lead';
import CallLog from '@/models/automation/CallLog';
import { withPlanAccess } from '@/lib/accessControl';
import { rateLimit } from '@/lib/rateLimit';
import { serverErrorMessage } from '@/lib/api/serverError';
import { connectCall } from '@/lib/telephony/exotel';
import { loadExotel, agentPhoneFor, ensureWebhookToken, webhookUrls, serializeCall } from '@/lib/telephony/callLog';

/**
 * Click-to-call. POST { leadId }
 * Exotel rings the agent's saved mobile first, then the lead, from the business ExoPhone.
 * Everything comes from the session + database — never from the request body — so a user can
 * only call leads of their own workspace.
 * When calling isn't set up, responds { success:false, fallback:'tel', phone } and the browser
 * opens the phone's dialpad (the old behaviour).
 */
const fail = (error, status, extra = {}) => NextResponse.json({ success: false, error, ...extra }, { status });

function publicOrigin(req) {
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || '';
  if (!host || /^(localhost|127\.|\[::1\])/.test(host)) return null; // Exotel can't reach a local machine
  return `https://${host}`;
}

export const POST = withPlanAccess('integrations', async (req) => {
  try {
    await dbConnect();
    const { leadId } = await req.json().catch(() => ({}));
    if (!mongoose.isValidObjectId(leadId)) return fail('Choose a lead to call.', 400);

    const businessId = req.user.businessId;
    const lead = await Lead.findOne({ _id: leadId, businessId }).select('name phone').lean();
    if (!lead) return fail('Lead not found.', 404);
    if (!lead.phone) return fail('This lead has no phone number.', 400);

    const loaded = await loadExotel(businessId);
    const ex = loaded?.ex;
    if (!ex?.enabled || !ex.apiKey) {
      return fail('Calling is not connected yet. Opening your phone instead.', 409, { fallback: 'tel', phone: lead.phone, code: 'not_connected' });
    }
    const agentPhone = agentPhoneFor(ex, req.user.userId);
    if (!agentPhone) {
      return fail('Add your mobile number in Calls → Setup so Exotel knows which phone to ring.', 409, { fallback: 'tel', phone: lead.phone, code: 'no_agent_phone' });
    }
    if (!ex.defaultExophone) return fail('Choose the business number in Calls → Setup.', 409, { fallback: 'tel', phone: lead.phone, code: 'no_exophone' });

    const limited = await rateLimit(`calls:initiate:${req.user.userId}`, 20, 60);
    if (!limited.success) return fail('Too many calls started in a minute. Please wait a moment.', 429);

    const call = await CallLog.create({
      businessId,
      leadId: lead._id,
      userId: req.user.userId,
      direction: 'outbound',
      status: 'queued',
      from: agentPhone,
      to: lead.phone,
      customerNumber: lead.phone,
      agentNumber: agentPhone,
      businessNumber: ex.defaultExophone,
      startedAt: new Date(),
    });

    const origin = publicOrigin(req);
    const statusCallback = origin ? webhookUrls(origin, String(businessId), await ensureWebhookToken(businessId)).status : undefined;

    const result = await connectCall(
      { accountSid: ex.accountSid, apiKey: ex.apiKey, apiToken: ex.apiToken, subdomain: ex.subdomain },
      { from: agentPhone, to: lead.phone, callerId: ex.defaultExophone, record: ex.recordCalls !== false, statusCallback, customField: String(call._id) }
    );

    if (!result.ok) {
      await CallLog.updateOne({ _id: call._id }, { $set: { status: 'failed', error: result.error, endedAt: new Date() } });
      return fail(result.error, 502, { fallback: 'tel', phone: lead.phone, code: 'provider_error' });
    }

    const updated = await CallLog.findOneAndUpdate(
      { _id: call._id },
      { $set: { providerCallSid: result.sid || undefined, status: result.status === 'queued' ? 'queued' : 'ringing' } },
      { new: true }
    );
    return NextResponse.json({
      success: true,
      data: { provider: 'exotel', ...serializeCall(updated, { lead }) },
    });
  } catch (error) {
    return fail(serverErrorMessage(error), 500);
  }
});

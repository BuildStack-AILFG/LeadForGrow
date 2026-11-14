/**
 * Call logging for cloud telephony (Exotel).
 *
 * recordCallEvent() is the one place a call's state changes. It is called by:
 *  - /api/automation/calls/initiate  (outbound call created, status queued)
 *  - /api/webhooks/exotel/status     (terminal status + recording for calls we placed)
 *  - /api/webhooks/exotel/incoming   (Passthru: incoming call arrives / answered or missed)
 * Webhook retries are harmless: the call is found by its Exotel CallSid and its status
 * never moves backwards. Side effects (timeline, missed-call alert, automation) run once,
 * on the transition to a final status.
 */
import crypto from 'crypto';
import mongoose from 'mongoose';
import CallLog from '@/models/automation/CallLog';
import Lead from '@/models/automation/Lead';
import Activity from '@/models/automation/Activity';
import Notification from '@/models/automation/Notification';
import Business from '@/models/Business';
import { encrypt, decryptMaybe } from '@/lib/encryption';
import { publishEvent } from '@/lib/realtime/hub';
import { REALTIME_EVENTS } from '@/lib/realtime/constants';
import { emitNotification } from '@/lib/realtime/publish';
import { isFinalStatus, statusRank, last10 } from '@/lib/telephony/exotel';
import { tokensMatch } from '@/lib/instagram/verifyToken';

const TOKEN_PATH = 'integrationCredentials.exotel.webhookToken';
const SECRET_FIELDS = '+integrationCredentials.exotel.apiKey +integrationCredentials.exotel.apiToken +integrationCredentials.exotel.webhookToken';

export function newWebhookToken() {
  return `lfg_ex_${crypto.randomBytes(18).toString('hex')}`;
}

/** Business with decrypted Exotel credentials, or null when Exotel isn't connected. */
export async function loadExotel(businessId) {
  if (!mongoose.isValidObjectId(businessId)) return null;
  // '+field' only adds the hidden secrets to the normal projection (listing the parent path as
  // well makes MongoDB reject the query with a path collision).
  const business = await Business.findById(businessId).select(SECRET_FIELDS).lean();
  const ex = business?.integrationCredentials?.exotel;
  if (!business || !ex) return { business, ex: null };
  return {
    business,
    ex: {
      ...ex,
      apiKey: decryptMaybe(ex.apiKey),
      apiToken: decryptMaybe(ex.apiToken),
      webhookToken: decryptMaybe(ex.webhookToken),
    },
  };
}

/** The business's plain webhook token, creating one if missing. */
export async function ensureWebhookToken(businessId) {
  const loaded = await loadExotel(businessId);
  if (loaded?.ex?.webhookToken) return loaded.ex.webhookToken;
  const token = newWebhookToken();
  await Business.updateOne(
    { _id: businessId, [TOKEN_PATH]: { $in: [null, ''] } },
    { $set: { [TOKEN_PATH]: encrypt(token) } }
  );
  const fresh = await loadExotel(businessId);
  return fresh?.ex?.webhookToken || token;
}

/** Webhook auth: ?b=<businessId>&t=<token>. Returns the loaded business+creds, or null. */
export async function authenticateWebhook(businessId, token) {
  if (!businessId || !token) return null;
  const loaded = await loadExotel(businessId);
  if (!loaded?.ex?.enabled || !loaded.ex.webhookToken) return null;
  return tokensMatch(loaded.ex.webhookToken, token) ? loaded : null;
}

export function webhookUrls(origin, businessId, token) {
  const q = `b=${businessId}&t=${encodeURIComponent(token)}`;
  return {
    status: `${origin}/api/webhooks/exotel/status?${q}`,
    incoming: `${origin}/api/webhooks/exotel/incoming?${q}`,
  };
}

/** The agent mobile number saved for a user (Setup → team numbers). */
export function agentPhoneFor(ex, userId) {
  const row = (ex?.agents || []).find((a) => String(a.userId) === String(userId));
  return row?.phone || '';
}

/** Which agent an inbound call rang (by the number Exotel dialled). */
export function agentForNumber(ex, number) {
  const n = last10(number);
  if (!n) return null;
  const row = (ex?.agents || []).find((a) => last10(a.phone) === n);
  return row?.userId || null;
}

export function activityTypeFor(call) {
  if (call.direction === 'outbound') return 'call_outgoing';
  return call.status === 'completed' ? 'call_incoming' : 'call_missed';
}

function fmtDuration(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
}

export function activityDescription(call) {
  const label = { busy: 'busy', no_answer: 'not answered', failed: 'failed', canceled: 'cancelled' }[call.status];
  if (call.direction === 'outbound') {
    return call.status === 'completed' ? `Outgoing call · ${fmtDuration(call.durationSec)}` : `Outgoing call ${label || call.status}`;
  }
  return call.status === 'completed' ? `Incoming call · ${fmtDuration(call.durationSec)}` : 'Missed call';
}

async function findLeadForCaller(businessId, phone) {
  const n = last10(phone);
  if (!n) return null;
  const { matchCustomer } = await import('@/lib/omnichannel/customerMatching');
  const { lead } = await matchCustomer(businessId, { phone, channel: 'call', name: `Caller ${n.slice(-4)}` });
  return lead || null;
}

async function emitCall(businessId, call) {
  try {
    await publishEvent(businessId, {
      type: REALTIME_EVENTS.CALL_UPDATED,
      data: {
        callId: String(call._id),
        leadId: call.leadId ? String(call.leadId) : null,
        userId: call.userId ? String(call.userId) : null,
        direction: call.direction,
        status: call.status,
        durationSec: call.durationSec,
        customerNumber: call.customerNumber,
        hasRecording: call.hasRecording,
      },
    });
  } catch { /* realtime is best-effort */ }
}

async function onFinal(business, call) {
  const businessId = business._id;
  if (call.leadId) {
    await Activity.create({
      businessId,
      leadId: call.leadId,
      type: activityTypeFor(call),
      description: activityDescription(call),
      performedBy: call.direction === 'outbound' ? call.userId : undefined,
      metadata: { callId: call._id, direction: call.direction, status: call.status, durationSec: call.durationSec },
    }).catch((e) => console.warn('[calls] activity failed:', e.message));
    if (call.direction === 'outbound' || call.status === 'completed') {
      await Lead.updateOne({ _id: call.leadId }, { $set: { lastContactedAt: new Date() } }).catch(() => {});
    }
  }

  if (call.direction === 'inbound' && call.status === 'missed') {
    const lead = call.leadId ? await Lead.findById(call.leadId).select('name assignedTo ownerId').lean() : null;
    const recipients = [...new Set([lead?.assignedTo, lead?.ownerId, business.ownerId].filter(Boolean).map(String))].slice(0, 3);
    for (const userId of recipients) {
      try {
        const n = await Notification.create({
          businessId,
          userId,
          type: 'missed_call',
          title: 'Missed call',
          message: `${lead?.name || call.customerNumber || 'A caller'} called and nobody answered.`,
          link: call.leadId ? `/automation/leads/${call.leadId}` : '/automation/call-integration?tab=missed',
          metadata: { callId: call._id, leadId: call.leadId },
        });
        await emitNotification(businessId, { notificationId: n._id, userId, type: n.type, title: n.title, message: n.message, link: n.link });
      } catch (e) {
        console.warn('[calls] missed-call notification failed:', e.message);
      }
    }
    if (lead) {
      try {
        const { dispatchAutomationEvent } = await import('@/lib/automation/triggerHub');
        await dispatchAutomationEvent({ ...lead, _id: call.leadId, businessId }, 'missed_call', { callId: String(call._id) });
      } catch (e) {
        console.warn('[calls] missed_call automation failed:', e.message);
      }
    }
  }
}

/**
 * Create or advance a call from a provider event.
 * @param {object} business  lean Business (needs _id, ownerId)
 * @param {object} ex        decrypted exotel settings
 * @param {object} event     from parseStatusCallback / parsePassthru
 * @param {object} [opts]    { callLogId } — our id echoed back in CustomField
 */
export async function recordCallEvent(business, ex, event, opts = {}) {
  const businessId = business._id;
  let call = null;
  if (event.sid) call = await CallLog.findOne({ provider: 'exotel', providerCallSid: event.sid, businessId });
  if (!call && opts.callLogId && mongoose.isValidObjectId(opts.callLogId)) {
    call = await CallLog.findOne({ _id: opts.callLogId, businessId });
  }

  const now = new Date();
  if (!call) {
    if (event.direction !== 'inbound') return null; // status for a call we never placed — ignore
    const lead = await findLeadForCaller(businessId, event.from);
    try {
      call = await CallLog.create({
        businessId,
        leadId: lead?._id,
        userId: agentForNumber(ex, event.agentNumber) || lead?.assignedTo || undefined,
        provider: 'exotel',
        providerCallSid: event.sid || undefined,
        direction: 'inbound',
        status: 'ringing',
        from: event.from,
        to: event.to,
        customerNumber: event.from,
        businessNumber: event.to,
        agentNumber: event.agentNumber || undefined,
        startedAt: event.startedAt || now,
        lastEventAt: now,
      });
      await emitCall(businessId, call);
    } catch (e) {
      if (e?.code !== 11000) throw e; // two Passthru hits raced — use the one that won
      call = await CallLog.findOne({ provider: 'exotel', providerCallSid: event.sid, businessId });
    }
    if (!call) return null;
  }

  const wasFinal = isFinalStatus(call.status);
  const update = { lastEventAt: now };
  if (event.sid && !call.providerCallSid) update.providerCallSid = event.sid;
  if (statusRank(event.status) > statusRank(call.status)) update.status = event.status;
  if (event.durationSec && !call.durationSec) update.durationSec = event.durationSec;
  if (event.recordingUrl && !call.hasRecording) { update.recordingUrl = event.recordingUrl; update.hasRecording = true; }
  if (event.endedAt && !call.endedAt && isFinalStatus(update.status || call.status)) update.endedAt = event.endedAt;
  if (event.agentNumber && !call.agentNumber) update.agentNumber = event.agentNumber;
  if (!call.userId && event.agentNumber) {
    const uid = agentForNumber(ex, event.agentNumber);
    if (uid) update.userId = uid;
  }

  // Only the request that actually moves the call to a final status runs the side effects.
  const guard = { _id: call._id };
  if (update.status && isFinalStatus(update.status) && !wasFinal) guard.status = call.status;
  const saved = await CallLog.findOneAndUpdate(guard, { $set: update }, { new: true });
  if (!saved) return CallLog.findById(call._id);

  await Business.updateOne({ _id: businessId }, { $set: { 'integrationCredentials.exotel.lastEventAt': now } }).catch(() => {});
  if (!wasFinal && isFinalStatus(saved.status)) await onFinal(business, saved);
  await emitCall(businessId, saved);
  return saved;
}

/** Public JSON for the UI (never the provider recording URL). */
export function serializeCall(c, { lead, agent } = {}) {
  return {
    id: String(c._id),
    direction: c.direction,
    status: c.status,
    customerNumber: c.customerNumber || (c.direction === 'outbound' ? c.to : c.from) || '',
    businessNumber: c.businessNumber || '',
    durationSec: c.durationSec || 0,
    hasRecording: !!c.hasRecording,
    notes: c.notes || '',
    outcome: c.outcome || null,
    followUpTaskId: c.followUpTaskId ? String(c.followUpTaskId) : null,
    error: c.error || null,
    startedAt: c.startedAt || c.createdAt,
    endedAt: c.endedAt || null,
    lead: lead ? { id: String(lead._id), name: lead.name || '', phone: lead.phone || '' } : (c.leadId ? { id: String(c.leadId) } : null),
    agent: agent ? { id: String(agent._id), name: agent.name || [agent.firstName, agent.lastName].filter(Boolean).join(' ') || agent.email || '' } : (c.userId ? { id: String(c.userId) } : null),
  };
}

/** Mongo filter for the call-log tabs. */
export function callViewFilter(view) {
  if (view === 'outgoing') return { direction: 'outbound' };
  if (view === 'incoming') return { direction: 'inbound', status: { $ne: 'missed' } };
  if (view === 'missed') return { direction: 'inbound', status: 'missed' };
  return {};
}

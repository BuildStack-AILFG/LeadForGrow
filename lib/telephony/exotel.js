/**
 * Exotel cloud telephony — request building and webhook parsing.
 *
 * Pure helpers (no DB) so they can be unit-tested with a mocked fetch.
 *  - connectCall: click-to-call. Exotel rings `from` (the agent's mobile) first, then `to`
 *    (the customer), showing `callerId` (the business ExoPhone) to the customer.
 *  - verifyAccount / listExophones: used when a business connects its account.
 *  - parseStatusCallback: the terminal StatusCallback Exotel sends for calls we placed.
 *  - parsePassthru: Exotel's Passthru applet, used in the incoming call flow (once when the call
 *    arrives, once after the Connect applet — that second hit tells us answered vs missed).
 *
 * Docs: https://developer.exotel.com/api/ (v1 Calls/connect, call details, Passthru applet).
 */

export const EXOTEL_HOSTS = ['api.exotel.com', 'api.in.exotel.com'];

// Our call statuses, ordered: a later event may never move a call to an earlier rank.
export const CALL_STATUSES = ['queued', 'ringing', 'in_progress', 'completed', 'busy', 'no_answer', 'failed', 'canceled', 'missed'];
export const FINAL_STATUSES = ['completed', 'busy', 'no_answer', 'failed', 'canceled', 'missed'];

export function isFinalStatus(s) {
  return FINAL_STATUSES.includes(s);
}

/** Rank used to keep webhook retries / out-of-order events from going backwards. */
export function statusRank(s) {
  if (isFinalStatus(s)) return 3;
  if (s === 'in_progress') return 2;
  if (s === 'ringing') return 1;
  return 0;
}

const EXOTEL_STATUS_MAP = {
  queued: 'queued',
  ringing: 'ringing',
  'in-progress': 'in_progress',
  completed: 'completed',
  busy: 'busy',
  'no-answer': 'no_answer',
  failed: 'failed',
  canceled: 'canceled',
  cancelled: 'canceled',
};

export function mapExotelStatus(raw) {
  return EXOTEL_STATUS_MAP[String(raw || '').toLowerCase().trim()] || null;
}

/** Digits only, Indian 10-digit numbers get the 0 prefix Exotel accepts; keeps + numbers as E.164. */
export function toExotelNumber(phone) {
  const s = String(phone || '').trim();
  if (!s) return '';
  const digits = s.replace(/\D/g, '');
  if (!digits) return '';
  if (s.startsWith('+')) return `+${digits}`;
  if (digits.length === 10) return `0${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  return digits;
}

/** Last 10 digits — used to match numbers across formats (+91…, 0…, plain). */
export function last10(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : d;
}

function cleanHost(subdomain) {
  return EXOTEL_HOSTS.includes(subdomain) ? subdomain : EXOTEL_HOSTS[0];
}

export function authHeader({ apiKey, apiToken }) {
  return `Basic ${Buffer.from(`${apiKey}:${apiToken}`).toString('base64')}`;
}

function baseUrl({ subdomain, accountSid }) {
  return `https://${cleanHost(subdomain)}/v1/Accounts/${encodeURIComponent(accountSid)}`;
}

/** English error text for Exotel failures (never the raw provider body). */
export function describeExotelError(status, body) {
  const msg = body?.RestException?.Message || body?.message || '';
  // Exotel's own reason first — a 403 is usually an account limit, not bad credentials.
  if (/balance|recharge/i.test(msg)) return 'Your Exotel account has no call balance. Recharge it in the Exotel dashboard (Payment and Bills) and try again.';
  if (/kyc/i.test(msg)) return 'Exotel needs KYC completed on this account before it can place calls.';
  if (/dnd|ndnc/i.test(msg)) return 'This number is on the Do-Not-Disturb registry, so Exotel blocked the call.';
  if (/caller ?id|exophone|virtual number/i.test(msg)) return 'Exotel did not accept the business number (ExoPhone). Pick a number that belongs to this account.';
  if (/trial|whitelist|verified/i.test(msg)) return 'This Exotel trial account can only call numbers verified in Exotel. Verify the number there, or upgrade the account.';
  if (status === 401) return 'Exotel rejected these credentials. Check the Account SID, API key, API token and region.';
  if (status === 403) return 'Exotel refused this request for this account (permissions or account limits). Check the account in the Exotel dashboard.';
  if (status === 404) return 'Exotel could not find this account or call. Check the Account SID and region.';
  if (status === 429) return 'Exotel is rate limiting requests. Please try again in a minute.';
  if (status >= 500) return 'Exotel is temporarily unavailable. Please try again shortly.';
  return 'Exotel could not complete the request.';
}

async function exotelFetch(creds, path, { method = 'GET', form } = {}, fetchImpl = fetch) {
  const url = `${baseUrl(creds)}${path}`;
  const init = { method, headers: { Authorization: authHeader(creds), Accept: 'application/json' } };
  if (form) {
    init.headers['Content-Type'] = 'application/x-www-form-urlencoded';
    init.body = new URLSearchParams(form).toString();
  }
  const res = await fetchImpl(url, init);
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  if (!res.ok) return { ok: false, status: res.status, error: describeExotelError(res.status, body) };
  return { ok: true, status: res.status, body };
}

/** Checks the credentials with a cheap authenticated read. */
export async function verifyAccount(creds, fetchImpl = fetch) {
  if (!creds?.accountSid || !creds?.apiKey || !creds?.apiToken) {
    return { ok: false, error: 'Enter the Account SID, API key and API token.' };
  }
  const r = await exotelFetch(creds, '/Calls.json?PageSize=1', {}, fetchImpl);
  return r.ok ? { ok: true } : { ok: false, error: r.error };
}

/** ExoPhones on the account. Best effort — returns [] if this endpoint isn't available. */
export async function listExophones(creds, fetchImpl = fetch) {
  try {
    const url = `https://${cleanHost(creds.subdomain)}/v2_beta/Accounts/${encodeURIComponent(creds.accountSid)}/IncomingPhoneNumbers`;
    const res = await fetchImpl(url, { headers: { Authorization: authHeader(creds), Accept: 'application/json' } });
    if (!res.ok) return [];
    const body = await res.json();
    const list = body?.incoming_phone_numbers || body?.IncomingPhoneNumbers || [];
    return [...new Set(list.map((n) => n?.phone_number || n?.PhoneNumber).filter(Boolean).map(String))];
  } catch {
    return [];
  }
}

/**
 * Click-to-call. Returns { ok, sid, status } or { ok:false, error }.
 * `customField` comes back in the status callback (we put our CallLog id there).
 */
export async function connectCall(creds, { from, to, callerId, record = true, statusCallback, customField, timeLimit = 3600 }, fetchImpl = fetch) {
  const form = {
    From: toExotelNumber(from),
    To: toExotelNumber(to),
    CallerId: callerId,
    CallType: 'trans',
    Record: record ? 'true' : 'false',
    TimeLimit: String(timeLimit),
  };
  if (statusCallback) {
    form.StatusCallback = statusCallback;
    form['StatusCallbackEvents[0]'] = 'terminal';
    form.StatusCallbackContentType = 'application/json';
  }
  if (customField) form.CustomField = String(customField);
  if (!form.From || !form.To || !form.CallerId) return { ok: false, error: 'A call needs the agent number, the customer number and the business number.' };

  const r = await exotelFetch(creds, '/Calls/connect.json', { method: 'POST', form }, fetchImpl);
  if (!r.ok) return { ok: false, error: r.error };
  const call = r.body?.Call || {};
  return { ok: true, sid: call.Sid || null, status: mapExotelStatus(call.Status) || 'queued' };
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

function date(v) {
  if (!v) return null;
  const d = new Date(String(v).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(v)) ? '' : '+05:30'));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Normalises the terminal StatusCallback (JSON or form body) for a call we placed. */
export function parseStatusCallback(body = {}) {
  const b = body || {};
  const legs = Array.isArray(b.Legs) ? b.Legs : [];
  const status = mapExotelStatus(b.Status) || 'failed';
  const duration = num(b.ConversationDuration) ?? num(legs[1]?.OnCallDuration) ?? null;
  return {
    sid: String(b.CallSid || b.Sid || ''),
    status,
    direction: 'outbound',
    durationSec: status === 'completed' ? duration ?? 0 : 0,
    recordingUrl: b.RecordingUrl || null,
    startedAt: date(b.StartTime || b.DateCreated),
    endedAt: date(b.EndTime || b.DateUpdated),
    customField: b.CustomField ? String(b.CustomField) : null,
  };
}

/**
 * Normalises a Passthru hit from an incoming call flow.
 * First hit (before Connect): no DialCallStatus → status 'ringing'.
 * Second hit (after Connect): DialCallStatus tells us answered (completed) or missed.
 */
export function parsePassthru(q = {}) {
  const get = (k) => (q[k] == null ? '' : String(q[k]));
  const dial = get('DialCallStatus').toLowerCase();
  const callType = get('CallType').toLowerCase();
  const dialDuration = num(get('DialCallDuration')) ?? 0;

  let status = 'ringing';
  if (dial) {
    status = dial === 'completed' && dialDuration > 0 ? 'completed' : 'missed';
  } else if (callType === 'completed') {
    status = 'completed';
  } else if (callType === 'call-attempt' || callType === 'client-hangup' || callType === 'incomplete') {
    status = 'missed';
  }

  return {
    sid: get('CallSid'),
    direction: 'inbound',
    status,
    from: get('CallFrom') || get('From'),
    to: get('CallTo') || get('To'),
    agentNumber: get('DialWhomNumber') || null,
    durationSec: status === 'completed' ? dialDuration : 0,
    recordingUrl: get('RecordingUrl') || null,
    startedAt: date(get('StartTime') || get('Created')),
    endedAt: status === 'ringing' ? null : date(get('EndTime')) || new Date(),
  };
}

/**
 * Call details from Exotel (GET Calls/<sid>) — used when a StatusCallback never arrives
 * (webhook unreachable, e.g. local development) so the call still gets its final status,
 * duration and recording.
 */
export async function getCall(creds, sid, fetchImpl = fetch) {
  if (!sid) return { ok: false, error: 'No call id.' };
  const r = await exotelFetch(creds, `/Calls/${encodeURIComponent(sid)}.json`, {}, fetchImpl);
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, event: parseCallDetails(r.body?.Call || {}) };
}

export function parseCallDetails(c = {}) {
  const status = mapExotelStatus(c.Status) || 'queued';
  return {
    sid: String(c.Sid || ''),
    status,
    direction: 'outbound',
    durationSec: status === 'completed' ? num(c.Duration) ?? 0 : 0,
    recordingUrl: c.RecordingUrl || null,
    startedAt: date(c.StartTime || c.DateCreated),
    endedAt: isFinalStatus(status) ? date(c.EndTime || c.DateUpdated) : null,
  };
}

/** Only Exotel's own hosts (and its S3 recording buckets) may be fetched for recordings — no SSRF. */
export function isAllowedRecordingUrl(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  if (/(^|\.)exotel\.(com|in)$/.test(host)) return true;
  if (/(^|\.)amazonaws\.com$/.test(host) && /exotel/i.test(u.hostname + u.pathname)) return true;
  return false;
}

/** Whether to send our Exotel credentials when fetching this recording URL. */
export function recordingNeedsAuth(url) {
  try { return /(^|\.)exotel\.(com|in)$/.test(new URL(url).hostname.toLowerCase()); } catch { return false; }
}

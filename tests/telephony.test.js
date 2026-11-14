/**
 * Exotel calling: request building, webhook parsing, status rules, tenant-safe routes.
 * Offline — fetch is mocked, no database.
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import fs from 'node:fs';

register(new URL('../scripts/test-alias-hooks.mjs', import.meta.url));

let ex;
let log;
before(async () => {
  ex = await import('../lib/telephony/exotel.js');
  log = await import('../lib/telephony/callLog.js');
});

const creds = { accountSid: 'acme1', apiKey: 'KEY', apiToken: 'TOKEN', subdomain: 'api.in.exotel.com' };

function mockFetch(responses) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init });
    const r = responses.shift() || { status: 200, body: {} };
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
  };
  fn.calls = calls;
  return fn;
}

describe('Exotel number formatting', () => {
  it('formats Indian numbers the way Exotel accepts them', () => {
    assert.equal(ex.toExotelNumber('98765 43210'), '09876543210');
    assert.equal(ex.toExotelNumber('+91 98765-43210'), '+919876543210');
    assert.equal(ex.toExotelNumber('919876543210'), '+919876543210');
    assert.equal(ex.toExotelNumber(''), '');
    assert.equal(ex.last10('+91 98765 43210'), '9876543210');
  });
});

describe('connectCall (click-to-call)', () => {
  it('posts to the right region host with basic auth and the call fields', async () => {
    const f = mockFetch([{ status: 200, body: { Call: { Sid: 'abc123', Status: 'in-progress' } } }]);
    const r = await ex.connectCall(creds, {
      from: '9876543210', to: '+91 91234 56789', callerId: '08047112345',
      record: true, statusCallback: 'https://x.test/cb', customField: 'call1',
    }, f);
    assert.deepEqual(r, { ok: true, sid: 'abc123', status: 'in_progress' });
    const { url, init } = f.calls[0];
    assert.equal(url, 'https://api.in.exotel.com/v1/Accounts/acme1/Calls/connect.json');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.Authorization, `Basic ${Buffer.from('KEY:TOKEN').toString('base64')}`);
    const form = new URLSearchParams(init.body);
    assert.equal(form.get('From'), '09876543210');
    assert.equal(form.get('To'), '+919123456789');
    assert.equal(form.get('CallerId'), '08047112345');
    assert.equal(form.get('Record'), 'true');
    assert.equal(form.get('StatusCallback'), 'https://x.test/cb');
    assert.equal(form.get('StatusCallbackEvents[0]'), 'terminal');
    assert.equal(form.get('StatusCallbackContentType'), 'application/json');
    assert.equal(form.get('CustomField'), 'call1');
  });

  it('turns Exotel failures into plain English, never the raw body', async () => {
    const f = mockFetch([{ status: 401, body: { RestException: { Message: 'Authentication failed xyz' } } }]);
    const r = await ex.connectCall(creds, { from: '9876543210', to: '9123456789', callerId: '080' }, f);
    assert.equal(r.ok, false);
    assert.match(r.error, /rejected these credentials/);
    assert.doesNotMatch(r.error, /xyz/);
  });

  it('explains account limits from Exotel\'s own message (a 403 is not a credentials problem)', async () => {
    const f = mockFetch([{ status: 403, body: { RestException: { Status: 403, Message: 'Insufficient balance to make a call. Please recharge your account.' } } }]);
    const r = await ex.connectCall(creds, { from: '8810873052', to: '8810873052', callerId: '09513886363' }, f);
    assert.equal(r.ok, false);
    assert.match(r.error, /no call balance/);
    assert.doesNotMatch(r.error, /credentials/);
    assert.match(ex.describeExotelError(403, {}), /refused this request/);
  });

  it('refuses to dial without both numbers and a caller id', async () => {
    const f = mockFetch([]);
    const r = await ex.connectCall(creds, { from: '', to: '9123456789', callerId: '080' }, f);
    assert.equal(r.ok, false);
    assert.equal(f.calls.length, 0);
  });

  it('falls back to the Singapore host for an unknown region', async () => {
    const f = mockFetch([{ status: 200, body: {} }]);
    await ex.verifyAccount({ ...creds, subdomain: 'evil.example.com' }, f);
    assert.match(f.calls[0].url, /^https:\/\/api\.exotel\.com\//);
  });
});

describe('Status callback and Passthru parsing', () => {
  it('maps a finished outbound call with duration and recording', () => {
    const e = ex.parseStatusCallback({
      CallSid: 's1', Status: 'completed', ConversationDuration: '83', RecordingUrl: 'https://recordings.exotel.com/x.mp3',
      StartTime: '2026-11-14 10:00:00', EndTime: '2026-11-14 10:01:30', CustomField: 'abc',
    });
    assert.equal(e.sid, 's1');
    assert.equal(e.status, 'completed');
    assert.equal(e.durationSec, 83);
    assert.equal(e.customField, 'abc');
    assert.equal(e.startedAt.toISOString(), '2026-11-14T04:30:00.000Z'); // IST, not UTC
  });

  it('an unanswered outbound call has no talk time', () => {
    const e = ex.parseStatusCallback({ CallSid: 's2', Status: 'no-answer', ConversationDuration: '0' });
    assert.equal(e.status, 'no_answer');
    assert.equal(e.durationSec, 0);
  });

  it('first Passthru hit = ringing, second hit decides answered or missed', () => {
    assert.equal(ex.parsePassthru({ CallSid: 'i1', CallFrom: '09876543210', CallTo: '08047112345' }).status, 'ringing');
    const answered = ex.parsePassthru({ CallSid: 'i1', DialCallStatus: 'completed', DialCallDuration: '45', DialWhomNumber: '09999988888' });
    assert.equal(answered.status, 'completed');
    assert.equal(answered.durationSec, 45);
    assert.equal(answered.agentNumber, '09999988888');
    for (const dial of ['no-answer', 'busy', 'failed', 'canceled']) {
      assert.equal(ex.parsePassthru({ CallSid: 'i1', DialCallStatus: dial }).status, 'missed', dial);
    }
    assert.equal(ex.parsePassthru({ CallSid: 'i1', CallType: 'call-attempt' }).status, 'missed');
  });

  it('never moves a call backwards (webhook retries / out-of-order events)', () => {
    assert.ok(ex.statusRank('completed') > ex.statusRank('in_progress'));
    assert.ok(ex.statusRank('in_progress') > ex.statusRank('ringing'));
    assert.equal(ex.statusRank('missed'), ex.statusRank('completed'));
    assert.ok(ex.isFinalStatus('missed') && !ex.isFinalStatus('ringing'));
  });
});

describe('Recording URLs (no SSRF)', () => {
  it('only fetches Exotel recording hosts over https', () => {
    assert.ok(ex.isAllowedRecordingUrl('https://recordings.exotel.com/acme/x.mp3'));
    assert.ok(ex.isAllowedRecordingUrl('https://s3-ap-southeast-1.amazonaws.com/exotelrecordings/acme/x.mp3'));
    assert.ok(!ex.isAllowedRecordingUrl('http://recordings.exotel.com/x.mp3'));
    assert.ok(!ex.isAllowedRecordingUrl('https://169.254.169.254/latest/meta-data'));
    assert.ok(!ex.isAllowedRecordingUrl('https://evil.com/exotel.mp3'));
    assert.ok(!ex.isAllowedRecordingUrl('https://exotel.com.evil.com/x.mp3'));
    assert.ok(ex.recordingNeedsAuth('https://recordings.exotel.com/x.mp3'));
    assert.ok(!ex.recordingNeedsAuth('https://s3.amazonaws.com/exotelrecordings/x.mp3')); // never send our keys to S3
  });
});

describe('Call log helpers', () => {
  it('describes calls for the lead timeline', () => {
    assert.equal(log.activityTypeFor({ direction: 'outbound', status: 'busy' }), 'call_outgoing');
    assert.equal(log.activityTypeFor({ direction: 'inbound', status: 'completed' }), 'call_incoming');
    assert.equal(log.activityTypeFor({ direction: 'inbound', status: 'missed' }), 'call_missed');
    assert.equal(log.activityDescription({ direction: 'outbound', status: 'completed', durationSec: 125 }), 'Outgoing call · 2m 5s');
    assert.equal(log.activityDescription({ direction: 'outbound', status: 'no_answer' }), 'Outgoing call not answered');
    assert.equal(log.activityDescription({ direction: 'inbound', status: 'missed' }), 'Missed call');
  });

  it('matches agents by phone in any format', () => {
    const settings = { agents: [{ userId: 'u1', phone: '09876543210' }, { userId: 'u2', phone: '+919123456789' }] };
    assert.equal(log.agentForNumber(settings, '+91 98765 43210'), 'u1');
    assert.equal(log.agentForNumber(settings, '9123456789'), 'u2');
    assert.equal(log.agentForNumber(settings, '9000000000'), null);
    assert.equal(log.agentPhoneFor(settings, 'u2'), '+919123456789');
    assert.equal(log.agentPhoneFor(settings, 'nobody'), '');
  });

  it('builds webhook URLs that carry the business and its token', () => {
    const u = log.webhookUrls('https://www.leadforgrow.com', 'b1', 'lfg_ex_tok');
    assert.equal(u.status, 'https://www.leadforgrow.com/api/webhooks/exotel/status?b=b1&t=lfg_ex_tok');
    assert.equal(u.incoming, 'https://www.leadforgrow.com/api/webhooks/exotel/incoming?b=b1&t=lfg_ex_tok');
    assert.match(log.newWebhookToken(), /^lfg_ex_[0-9a-f]{36}$/);
  });

  it('tab filters', () => {
    assert.deepEqual(log.callViewFilter('missed'), { direction: 'inbound', status: 'missed' });
    assert.deepEqual(log.callViewFilter('outgoing'), { direction: 'outbound' });
    assert.deepEqual(log.callViewFilter('incoming'), { direction: 'inbound', status: { $ne: 'missed' } });
    assert.deepEqual(log.callViewFilter('all'), {});
  });

  it('never exposes the provider recording URL to the browser', () => {
    const out = log.serializeCall({ _id: 'c1', direction: 'outbound', status: 'completed', recordingUrl: 'https://recordings.exotel.com/x', hasRecording: true, to: '999' });
    assert.equal(out.hasRecording, true);
    assert.ok(!JSON.stringify(out).includes('recordings.exotel.com'));
    assert.equal(out.customerNumber, '999');
  });
});

describe('Route safety (source checks)', () => {
  const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

  it('click-to-call takes the workspace from the session, never from the body', () => {
    const src = read('app/api/automation/calls/initiate/route.js');
    assert.match(src, /Lead\.findOne\(\{ _id: leadId, businessId \}\)/);
    assert.match(src, /const businessId = req\.user\.businessId/);
    assert.doesNotMatch(src, /businessId:\s*bodyBusinessId|body\.businessId|apiKey:\s*ex\.apiKey,\s*\n\s*leadId/);
    assert.doesNotMatch(src, /return NextResponse\.json\(\{[^}]*apiKey/s);
  });

  it('settings GET never returns keys or tokens', () => {
    const src = read('app/api/automation/telephony/exotel/route.js');
    const payload = src.slice(src.indexOf('async function payload'), src.indexOf('async function requireManager'));
    assert.doesNotMatch(payload, /apiKey:\s*ex\.apiKey|apiToken:|webhookToken:/);
    assert.match(payload, /hasApiKey: !!ex\.apiKey/);
  });

  it('webhooks are token-checked and the old unauthenticated stack is gone', () => {
    for (const p of ['app/api/webhooks/exotel/status/route.js', 'app/api/webhooks/exotel/incoming/route.js']) {
      assert.match(read(p), /authenticateWebhook\(sp\.get\('b'\), sp\.get\('t'\)\)/, p);
    }
    assert.ok(!fs.existsSync(new URL('../lib/call-automation', import.meta.url)));
    assert.ok(!fs.existsSync(new URL('../app/api/automation/call-integration', import.meta.url)));
    assert.ok(!fs.existsSync(new URL('../app/api/automation/calls/complete', import.meta.url)));
  });

  it('call records and recordings are scoped to the workspace (and to the agent for agent roles)', () => {
    for (const p of ['app/api/automation/calls/[id]/route.js', 'app/api/automation/calls/[id]/recording/route.js', 'app/api/automation/calls/route.js']) {
      const src = read(p);
      assert.match(src, /businessId/, p);
      assert.match(src, /ownOnly/, p);
    }
  });

  it('every new activity / notification type exists in the schemas', () => {
    const activity = read('models/automation/Activity.js');
    for (const t of ['call_outgoing', 'call_incoming', 'call_missed']) assert.ok(activity.includes(`'${t}'`), t);
    assert.ok(read('models/automation/Notification.js').includes("'missed_call'"));
  });
});

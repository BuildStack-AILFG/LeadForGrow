import { NextResponse } from 'next/server';
import { dbConnect } from '@/lib/mongodb';
import { rateLimit, clientIp } from '@/lib/rateLimit';
import { parseStatusCallback } from '@/lib/telephony/exotel';
import { authenticateWebhook, recordCallEvent } from '@/lib/telephony/callLog';

/**
 * Exotel StatusCallback for calls we placed (click-to-call).
 * URL: /api/webhooks/exotel/status?b=<businessId>&t=<per-business token>
 * Body is JSON (we ask for StatusCallbackContentType=application/json) or form-encoded.
 * Always answers 200 for a valid token so Exotel doesn't retry forever; idempotent by CallSid.
 */
async function readBody(req) {
  const type = req.headers.get('content-type') || '';
  if (type.includes('application/json')) return req.json().catch(() => ({}));
  const text = await req.text().catch(() => '');
  return Object.fromEntries(new URLSearchParams(text));
}

export async function POST(req) {
  const limited = await rateLimit(`exotel:status:${clientIp(req)}`, 300, 60);
  if (!limited.success) return NextResponse.json({ ok: false }, { status: 429 });

  const sp = new URL(req.url).searchParams;
  await dbConnect();
  const auth = await authenticateWebhook(sp.get('b'), sp.get('t'));
  if (!auth) return NextResponse.json({ ok: false }, { status: 401 });

  try {
    const event = parseStatusCallback(await readBody(req));
    if (!event.sid && !event.customField) return NextResponse.json({ ok: true, ignored: true });
    await recordCallEvent(auth.business, auth.ex, event, { callLogId: event.customField });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('[exotel:status]', error.message);
    return NextResponse.json({ ok: false }, { status: 500 }); // let Exotel retry
  }
}

import { NextResponse } from 'next/server';
import { dbConnect } from '@/lib/mongodb';
import { rateLimit, clientIp } from '@/lib/rateLimit';
import { parsePassthru } from '@/lib/telephony/exotel';
import { authenticateWebhook, recordCallEvent } from '@/lib/telephony/callLog';

/**
 * Exotel Passthru applet for INCOMING calls on the business number.
 * URL: /api/webhooks/exotel/incoming?b=<businessId>&t=<per-business token>
 *
 * Put this Passthru in the Exotel call flow twice:
 *   1. right at the start  → logs the call as ringing and links/creates the lead
 *   2. after the Connect applet → DialCallStatus says answered (completed) or missed
 * Exotel sends the call details as query parameters (GET by default; POST also accepted).
 * The response must be 200 or the flow takes the error branch, so failures are logged, not returned.
 */
async function handle(req) {
  const limited = await rateLimit(`exotel:incoming:${clientIp(req)}`, 300, 60);
  if (!limited.success) return new NextResponse('rate limited', { status: 429 });

  const url = new URL(req.url);
  const sp = url.searchParams;
  await dbConnect();
  const auth = await authenticateWebhook(sp.get('b'), sp.get('t'));
  if (!auth) return new NextResponse('unauthorized', { status: 401 });

  let params = Object.fromEntries(sp);
  if (req.method === 'POST') {
    const text = await req.text().catch(() => '');
    params = { ...params, ...Object.fromEntries(new URLSearchParams(text)) };
  }
  delete params.b;
  delete params.t;

  try {
    const event = parsePassthru(params);
    if (event.sid) await recordCallEvent(auth.business, auth.ex, event);
  } catch (error) {
    console.error('[exotel:incoming]', error.message);
  }
  return new NextResponse('OK', { status: 200, headers: { 'Content-Type': 'text/plain' } });
}

export const GET = handle;
export const POST = handle;

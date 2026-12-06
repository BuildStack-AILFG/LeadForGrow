import { NextResponse } from 'next/server';
import { dbConnect } from '@/lib/mongodb';
import { withPlanAccess } from '@/lib/accessControl';
import { publicWhatsappEmbeddedConfig, requestOrigin } from '@/lib/meta/platformApps';
import { completeEmbeddedSignup, EmbeddedSignupError } from '@/lib/whatsapp/embeddedSignup';
import { serverErrorMessage } from '@/lib/api/serverError';

/** GET: what the "Connect with Facebook" button needs (app id, configuration id). Never the secret. */
export const GET = withPlanAccess('settings', async () => {
  return NextResponse.json({ success: true, data: publicWhatsappEmbeddedConfig() });
});

/** POST { code, wabaId, phoneNumberId?, coexistence? }: finish Embedded Signup for the caller's business. */
export const POST = withPlanAccess('settings', async (req) => {
  try {
    await dbConnect();
    const body = await req.json().catch(() => ({}));
    const result = await completeEmbeddedSignup({
      businessId: req.user.businessId,
      body,
      origin: requestOrigin(req),
    });
    return NextResponse.json({ success: true, data: result });
  } catch (error) {
    if (error instanceof EmbeddedSignupError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    return NextResponse.json({ success: false, error: serverErrorMessage(error) }, { status: 500 });
  }
});

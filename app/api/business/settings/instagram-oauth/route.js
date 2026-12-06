import { NextResponse } from 'next/server';
import { dbConnect } from '@/lib/mongodb';
import { withPlanAccess } from '@/lib/accessControl';
import { instagramLoginConfig, instagramRedirectUri } from '@/lib/meta/platformApps';
import { buildAuthorizeUrl, makeState, completeInstagramOAuth, InstagramOAuthError } from '@/lib/instagram/oauth';
import { serverErrorMessage } from '@/lib/api/serverError';

/** GET: { enabled, missing, authUrl?, redirectUri } for the "Connect with Instagram" button. */
export const GET = withPlanAccess('settings', async (req) => {
  try {
    const cfg = instagramLoginConfig();
    const redirectUri = instagramRedirectUri(req);
    if (!cfg.enabled) {
      return NextResponse.json({ success: true, data: { enabled: false, missing: cfg.missing, redirectUri } });
    }
    const authUrl = buildAuthorizeUrl({ appId: cfg.appId, redirectUri, state: makeState(req.user.businessId, req.user.userId) });
    return NextResponse.json({ success: true, data: { enabled: true, missing: [], authUrl, redirectUri } });
  } catch (error) {
    const status = error instanceof InstagramOAuthError ? error.status : 500;
    return NextResponse.json({ success: false, error: status === 500 ? serverErrorMessage(error) : error.message }, { status });
  }
});

/** POST { code, state }: finish the login started by GET. */
export const POST = withPlanAccess('settings', async (req) => {
  try {
    await dbConnect();
    const body = await req.json().catch(() => ({}));
    const result = await completeInstagramOAuth({
      businessId: req.user.businessId,
      userId: req.user.userId,
      code: body.code,
      state: body.state,
      redirectUri: instagramRedirectUri(req),
    });
    return NextResponse.json({ success: true, data: result });
  } catch (error) {
    if (error instanceof InstagramOAuthError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    return NextResponse.json({ success: false, error: serverErrorMessage(error) }, { status: 500 });
  }
});

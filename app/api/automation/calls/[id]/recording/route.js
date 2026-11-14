import { NextResponse } from 'next/server';
import mongoose from 'mongoose';
import { dbConnect } from '@/lib/mongodb';
import CallLog from '@/models/automation/CallLog';
import { withPlanAccess } from '@/lib/accessControl';
import { resolveTaskScopeForUser } from '@/lib/crm/taskVisibility';
import { authHeader, isAllowedRecordingUrl, recordingNeedsAuth } from '@/lib/telephony/exotel';
import { loadExotel } from '@/lib/telephony/callLog';

/**
 * GET /api/automation/calls/:id/recording — streams the call recording.
 * The provider's URL never reaches the browser; the call must belong to the user's workspace
 * (and to the agent, for agent roles). Range requests are passed through so the player can seek.
 */
export const GET = withPlanAccess('integrations', async (req, { params }) => {
  try {
    await dbConnect();
    const { id } = await params;
    if (!mongoose.isValidObjectId(id)) return new NextResponse('Not found', { status: 404 });
    const scope = await resolveTaskScopeForUser(req.user);
    const filter = { _id: id, businessId: req.user.businessId, hasRecording: true };
    if (scope.ownOnly) filter.userId = scope.userId;
    const call = await CallLog.findOne(filter).select('+recordingUrl').lean();
    if (!call?.recordingUrl || !isAllowedRecordingUrl(call.recordingUrl)) return new NextResponse('Recording not available', { status: 404 });

    const headers = {};
    const range = req.headers.get('range');
    if (range && /^bytes=\d*-\d*$/.test(range)) headers.Range = range;
    if (recordingNeedsAuth(call.recordingUrl)) {
      const ex = (await loadExotel(req.user.businessId))?.ex;
      if (ex?.apiKey) headers.Authorization = authHeader(ex);
    }

    const upstream = await fetch(call.recordingUrl, { headers, redirect: 'follow' });
    if (!upstream.ok && upstream.status !== 206) return new NextResponse('Recording not available', { status: 404 });

    const out = new Headers({
      'Content-Type': upstream.headers.get('content-type') || 'audio/mpeg',
      'Cache-Control': 'private, max-age=3600',
      'Accept-Ranges': 'bytes',
    });
    for (const h of ['content-length', 'content-range']) {
      const v = upstream.headers.get(h);
      if (v) out.set(h, v);
    }
    return new NextResponse(upstream.body, { status: upstream.status, headers: out });
  } catch {
    return new NextResponse('Recording not available', { status: 404 });
  }
});

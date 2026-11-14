import { NextResponse } from 'next/server';
import mongoose from 'mongoose';
import { dbConnect } from '@/lib/mongodb';
import Business from '@/models/Business';
import { withPlanAccess } from '@/lib/accessControl';
import { encrypt } from '@/lib/encryption';
import { serverErrorMessage } from '@/lib/api/serverError';
import { resolveTaskScopeForUser } from '@/lib/crm/taskVisibility';
import { verifyAccount, listExophones, EXOTEL_HOSTS, toExotelNumber } from '@/lib/telephony/exotel';
import { loadExotel, ensureWebhookToken, webhookUrls } from '@/lib/telephony/callLog';

/**
 * Exotel connection (Calls → Setup).
 *   GET              → connection status, ExoPhones, team numbers, webhook URLs (no secrets)
 *   PUT  {accountSid, apiKey, apiToken, subdomain}  → verify with Exotel and connect (admins)
 *   PATCH {defaultExophone?, recordCalls?, agents?, myPhone?}  → settings (agents may only set myPhone)
 *   DELETE           → disconnect (admins). Call history is kept.
 */
const bad = (error, status = 400) => NextResponse.json({ success: false, error }, { status });
const PATH = 'integrationCredentials.exotel';

function originOf(req) {
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host');
  const proto = req.headers.get('x-forwarded-proto') || (host?.startsWith('localhost') ? 'http' : 'https');
  return host ? `${proto}://${host}` : new URL(req.url).origin;
}

function cleanPhone(p) {
  const s = String(p || '').trim();
  if (!s) return '';
  const digits = s.replace(/\D/g, '');
  return digits.length >= 10 && digits.length <= 15 ? toExotelNumber(s) : null;
}

async function payload(req) {
  const businessId = req.user.businessId;
  const loaded = await loadExotel(businessId);
  const ex = loaded?.ex || {};
  const connected = !!ex.enabled;
  const scope = await resolveTaskScopeForUser(req.user);
  let webhooks = null;
  if (connected) {
    const token = await ensureWebhookToken(businessId);
    webhooks = webhookUrls(originOf(req), String(businessId), token);
  }
  return {
    connected,
    canManage: !scope.ownOnly,
    accountSid: ex.accountSid || '',
    subdomain: ex.subdomain || EXOTEL_HOSTS[0],
    hasApiKey: !!ex.apiKey,
    exophones: ex.exophones || [],
    defaultExophone: ex.defaultExophone || '',
    recordCalls: ex.recordCalls !== false,
    agents: (ex.agents || []).map((a) => ({ userId: String(a.userId), phone: a.phone || '' })),
    myPhone: (ex.agents || []).find((a) => String(a.userId) === String(req.user.userId))?.phone || '',
    connectedAt: ex.connectedAt || null,
    lastEventAt: ex.lastEventAt || null,
    webhooks,
  };
}

async function requireManager(req) {
  const scope = await resolveTaskScopeForUser(req.user);
  return !scope.ownOnly;
}

export const GET = withPlanAccess('integrations', async (req) => {
  try {
    await dbConnect();
    return NextResponse.json({ success: true, data: await payload(req) });
  } catch (error) {
    return bad(serverErrorMessage(error), 500);
  }
});

export const PUT = withPlanAccess('integrations', async (req) => {
  try {
    await dbConnect();
    if (!(await requireManager(req))) return bad('Only an owner, admin or manager can connect Exotel.', 403);
    const body = await req.json().catch(() => ({}));
    const businessId = req.user.businessId;
    const saved = (await loadExotel(businessId))?.ex || {};

    const creds = {
      accountSid: String(body.accountSid || '').trim(),
      apiKey: String(body.apiKey || '').trim() || saved.apiKey || '',
      apiToken: String(body.apiToken || '').trim() || saved.apiToken || '',
      subdomain: EXOTEL_HOSTS.includes(body.subdomain) ? body.subdomain : EXOTEL_HOSTS[0],
    };
    if (!/^[A-Za-z0-9_-]{2,64}$/.test(creds.accountSid)) return bad('Enter a valid Exotel Account SID.');

    const check = await verifyAccount(creds);
    if (!check.ok) return bad(check.error);
    const exophones = await listExophones(creds);
    const defaultExophone = saved.defaultExophone && (exophones.length === 0 || exophones.includes(saved.defaultExophone))
      ? saved.defaultExophone
      : exophones[0] || saved.defaultExophone || '';

    const now = new Date();
    await Business.updateOne({ _id: businessId }, {
      $set: {
        [`${PATH}.enabled`]: true,
        [`${PATH}.accountSid`]: creds.accountSid,
        [`${PATH}.apiKey`]: encrypt(creds.apiKey),
        [`${PATH}.apiToken`]: encrypt(creds.apiToken),
        [`${PATH}.subdomain`]: creds.subdomain,
        [`${PATH}.exophones`]: exophones,
        [`${PATH}.defaultExophone`]: defaultExophone,
        [`${PATH}.connectedAt`]: saved.connectedAt || now,
        [`${PATH}.lastVerifiedAt`]: now,
      },
    });
    await ensureWebhookToken(businessId);
    return NextResponse.json({ success: true, data: await payload(req) });
  } catch (error) {
    return bad(serverErrorMessage(error), 500);
  }
});

export const PATCH = withPlanAccess('integrations', async (req) => {
  try {
    await dbConnect();
    const body = await req.json().catch(() => ({}));
    const businessId = req.user.businessId;
    const manager = await requireManager(req);
    const ex = (await loadExotel(businessId))?.ex || {};
    const set = {};

    if (body.myPhone !== undefined) {
      const phone = cleanPhone(body.myPhone);
      if (phone === null) return bad('Enter a valid mobile number (10 digits, or with country code).');
      const others = (ex.agents || []).filter((a) => String(a.userId) !== String(req.user.userId));
      set[`${PATH}.agents`] = phone ? [...others, { userId: req.user.userId, phone }] : others;
    }

    if (body.agents !== undefined || body.defaultExophone !== undefined || body.recordCalls !== undefined) {
      if (!manager) return bad('Only an owner, admin or manager can change these settings.', 403);
    }
    if (Array.isArray(body.agents)) {
      const rows = [];
      for (const a of body.agents.slice(0, 200)) {
        if (!mongoose.isValidObjectId(a?.userId)) continue;
        const phone = cleanPhone(a.phone);
        if (phone === null) return bad(`"${a.phone}" is not a valid mobile number.`);
        if (phone) rows.push({ userId: a.userId, phone });
      }
      set[`${PATH}.agents`] = rows;
    }
    if (body.defaultExophone !== undefined) {
      const n = String(body.defaultExophone || '').trim();
      if (n && ex.exophones?.length && !ex.exophones.includes(n) && !cleanPhone(n)) return bad('Choose a valid business number.');
      set[`${PATH}.defaultExophone`] = n;
      if (n && !(ex.exophones || []).includes(n)) set[`${PATH}.exophones`] = [...(ex.exophones || []), n];
    }
    if (body.recordCalls !== undefined) set[`${PATH}.recordCalls`] = !!body.recordCalls;

    if (Object.keys(set).length) await Business.updateOne({ _id: businessId }, { $set: set });
    return NextResponse.json({ success: true, data: await payload(req) });
  } catch (error) {
    return bad(serverErrorMessage(error), 500);
  }
});

export const DELETE = withPlanAccess('integrations', async (req) => {
  try {
    await dbConnect();
    if (!(await requireManager(req))) return bad('Only an owner, admin or manager can disconnect Exotel.', 403);
    await Business.updateOne({ _id: req.user.businessId }, {
      $set: { [`${PATH}.enabled`]: false },
      $unset: { [`${PATH}.apiKey`]: '', [`${PATH}.apiToken`]: '', [`${PATH}.webhookToken`]: '' },
    });
    return NextResponse.json({ success: true, data: await payload(req) });
  } catch (error) {
    return bad(serverErrorMessage(error), 500);
  }
});

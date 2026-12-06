/**
 * Instagram Business Login ("Connect with Instagram").
 *
 * 1. GET  /api/business/settings/instagram-oauth  -> authorize URL with a signed, 15-minute `state`
 *    that ties the login to the workspace + user who started it.
 * 2. Instagram sends the person back to /automation/settings/instagram/callback?code=…&state=…
 * 3. That page POSTs { code, state }; we check the state, swap the code for a short-lived token,
 *    then for a 60-day token, read the account (/me), store it and subscribe webhooks.
 * Long-lived tokens are extended by refreshExpiringInstagramTokens (called from the scheduler tick).
 */
import jwt from 'jsonwebtoken';
import Business from '@/models/Business';
import { encrypt, decryptMaybe } from '@/lib/encryption';
import { instagramLoginConfig, graphVersion } from '@/lib/meta/platformApps';
import { enableSubscriptions } from '@/lib/instagram/subscriptions';

export const SCOPES = [
  'instagram_business_basic',
  'instagram_business_manage_messages',
  'instagram_business_manage_comments',
];
const STATE_PURPOSE = 'ig_connect';
const STATE_TTL_SECONDS = 15 * 60;
const SHORT_TOKEN_SECONDS = 3600;

export class InstagramOAuthError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function secret() {
  const s = process.env.JWT_SECRET;
  if (!s) throw new InstagramOAuthError('JWT_SECRET is not configured on the server.', 500);
  return s;
}

export function makeState(businessId, userId) {
  return jwt.sign({ b: String(businessId), u: String(userId), p: STATE_PURPOSE }, secret(), { expiresIn: STATE_TTL_SECONDS });
}

export function readState(state, businessId, userId) {
  let data;
  try {
    data = jwt.verify(String(state || ''), secret());
  } catch {
    throw new InstagramOAuthError('This Instagram login link has expired. Click Connect with Instagram again.');
  }
  if (data.p !== STATE_PURPOSE || data.b !== String(businessId) || data.u !== String(userId)) {
    throw new InstagramOAuthError('This Instagram login was started from a different workspace or user.', 403);
  }
}

/** Pure: the Instagram authorize URL. */
export function buildAuthorizeUrl({ appId, redirectUri, state }) {
  const q = new URLSearchParams({
    force_reauth: 'true',
    client_id: appId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(','),
    state,
  });
  return `https://www.instagram.com/oauth/authorize?${q.toString()}`;
}

function errText(data, fallback) {
  const e = data?.error || {};
  return data?.error_message || e.error_user_msg || e.message || fallback;
}

async function exchangeCode(code, redirectUri, cfg) {
  const form = new URLSearchParams({
    client_id: cfg.appId,
    client_secret: cfg.appSecret,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
    code: String(code).replace(/#_$/, ''),
  });
  const res = await fetch('https://api.instagram.com/oauth/access_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  let data = await res.json().catch(() => ({}));
  if (Array.isArray(data?.data) && data.data[0]) data = data.data[0]; // older response shape
  if (!res.ok || !data?.access_token) throw new InstagramOAuthError(`Could not finish connecting Instagram: ${errText(data, `HTTP ${res.status}`)}`);
  return data;
}

async function longLivedToken(shortToken, cfg) {
  const params = new URLSearchParams({ grant_type: 'ig_exchange_token', client_secret: cfg.appSecret, access_token: shortToken });
  for (const base of ['https://graph.instagram.com', `https://graph.instagram.com/${graphVersion()}`]) {
    const res = await fetch(`${base}/access_token?${params.toString()}`);
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.access_token) return data;
  }
  return null;
}

async function readMe(token) {
  const res = await fetch(
    `https://graph.instagram.com/${graphVersion()}/me?fields=user_id,username,name,account_type,profile_picture_url&access_token=${encodeURIComponent(token)}`
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new InstagramOAuthError(`Instagram rejected the login: ${errText(data, `HTTP ${res.status}`)}`, 502);
  return data;
}

/** Finish the login for `businessId`. Returns { username, warnings }. */
export async function completeInstagramOAuth({ businessId, userId, code, state, redirectUri }) {
  const cfg = instagramLoginConfig();
  if (!cfg.enabled) throw new InstagramOAuthError(`Connect with Instagram is not set up on this server (missing ${cfg.missing.join(', ')}).`);
  if (!code) throw new InstagramOAuthError('Instagram did not send a login code. Start again from Settings → Instagram.');
  readState(state, businessId, userId);

  const short = await exchangeCode(code, redirectUri, cfg);
  const long = await longLivedToken(short.access_token, cfg);
  const token = long?.access_token || short.access_token; // the code is single-use: keep the 1-hour token if the swap fails
  const expiresIn = Number(long?.expires_in) || SHORT_TOKEN_SECONDS;
  const warnings = long ? [] : ['Instagram gave a 1-hour token only. Click Reconnect later if messages stop sending.'];

  const me = await readMe(token);
  const igUserId = String(me.user_id || me.id || '');
  if (!igUserId) throw new InstagramOAuthError('Instagram did not return an account id.', 502);
  if (me.account_type && !['BUSINESS', 'MEDIA_CREATOR'].includes(me.account_type)) {
    throw new InstagramOAuthError('Switch this Instagram account to a Professional (Business or Creator) account first. Personal accounts have no API access.');
  }

  const taken = await Business.findOne({
    _id: { $ne: businessId },
    'integrationCredentials.instagram.igUserId': igUserId,
    'integrationCredentials.instagram.enabled': true,
  }).select('_id').lean();
  if (taken) throw new InstagramOAuthError(`@${me.username || igUserId} is already connected to another workspace.`, 409);

  const scopes = Array.isArray(short.permissions)
    ? short.permissions
    : String(short.permissions || '').split(',').map((s) => s.trim()).filter(Boolean);

  const business = await Business.findById(businessId);
  if (!business) throw new InstagramOAuthError('Workspace not found', 404);
  const existing = business.integrationCredentials?.instagram?.toObject?.() || business.integrationCredentials?.instagram || {};
  business.integrationCredentials = business.integrationCredentials || {};
  business.integrationCredentials.instagram = {
    ...existing,
    enabled: true,
    // graph.instagram.com/{id}/messages takes the professional account id; send.js reads pageId first.
    pageId: igUserId,
    igUserId,
    username: me.username || existing.username,
    profilePicture: me.profile_picture_url || existing.profilePicture,
    accessToken: encrypt(token),
    connectionType: 'oauth',
    tokenExpiresAt: new Date(Date.now() + expiresIn * 1000),
    scopes,
    webhookStatus: 'pending',
    disconnectedAt: null,
    lastVerified: new Date(),
  };
  business.markModified('integrationCredentials');
  await business.save();

  const sub = await enableSubscriptions(business);
  await Business.updateOne(
    { _id: business._id },
    { $set: { 'integrationCredentials.instagram.webhookStatus': sub.success ? 'active' : 'error' } }
  );
  if (!sub.success) warnings.push(`Could not subscribe to messages and comments: ${sub.error}. Use "Enable" under Events from Instagram.`);
  if (!process.env.INSTAGRAM_APP_SECRET) warnings.push('INSTAGRAM_APP_SECRET is not set, so incoming Instagram events cannot be verified.');

  return { username: me.username || igUserId, warnings };
}

/**
 * Extend 60-day OAuth tokens that expire within `withinDays` (Meta allows it once a token is 24 h old).
 * Never throws; returns { refreshed, failed }.
 */
export async function refreshExpiringInstagramTokens({ withinDays = 10, limit = 50 } = {}) {
  const soon = new Date(Date.now() + withinDays * 86400 * 1000);
  const dayAgo = new Date(Date.now() - 86400 * 1000);
  const rows = await Business.find({
    'integrationCredentials.instagram.enabled': true,
    'integrationCredentials.instagram.connectionType': 'oauth',
    'integrationCredentials.instagram.tokenExpiresAt': { $lte: soon, $gt: new Date() },
    'integrationCredentials.instagram.lastVerified': { $lte: dayAgo },
  }).select('integrationCredentials.instagram.accessToken').limit(limit).lean();

  let refreshed = 0;
  let failed = 0;
  for (const b of rows) {
    try {
      const token = decryptMaybe(b.integrationCredentials?.instagram?.accessToken);
      const res = await fetch(`https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(token)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.access_token) throw new Error(errText(data, `HTTP ${res.status}`));
      await Business.updateOne({ _id: b._id }, {
        $set: {
          'integrationCredentials.instagram.accessToken': encrypt(data.access_token),
          'integrationCredentials.instagram.tokenExpiresAt': new Date(Date.now() + (Number(data.expires_in) || 60 * 86400) * 1000),
          'integrationCredentials.instagram.lastVerified': new Date(),
        },
      });
      refreshed += 1;
    } catch (e) {
      failed += 1;
      console.warn(`[instagram-oauth] token refresh failed for ${b._id}: ${e.message}`);
    }
  }
  return { refreshed, failed };
}

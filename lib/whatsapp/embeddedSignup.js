/**
 * Finish Meta's WhatsApp Embedded Signup ("Connect with Facebook").
 *
 * The browser runs FB.login with the platform app's configuration id; Meta returns a one-time `code`
 * (to the login callback) and the WhatsApp Business Account id + phone number id (as a postMessage
 * "WA_EMBEDDED_SIGNUP" FINISH event). The server then:
 *   1. swaps the code for a business token (platform app id + secret),
 *   2. reads the number, refusing one already connected to another workspace,
 *   3. subscribes the WABA to webhooks, pointed at this business's own webhook URL,
 *   4. registers the number for Cloud API with a random two-step PIN (not for coexistence numbers,
 *      which stay registered on the WhatsApp Business app), or, for coexistence, asks Meta to replay
 *      the app's contacts and chat history (allowed once, within 24 hours),
 *   5. stores everything on integrationCredentials.whatsapp (token and PIN encrypted).
 *
 * Webhook signatures from the platform app are verified with META_APP_SECRET, which is already a
 * signature candidate in lib/meta/webhookIngress.js.
 */
import crypto from 'crypto';
import Business from '@/models/Business';
import { encrypt, encryptOnce } from '@/lib/encryption';
import { whatsappEmbeddedConfig } from '@/lib/meta/platformApps';
import { ensureWabaSubscription } from '@/lib/whatsapp/webhookSubscription';
import { businessWebhookPath, joinWebhookUrl, isPublicHttpsOrigin } from '@/lib/meta/webhookUrls';

export class EmbeddedSignupError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function metaMessage(data, fallback) {
  const e = data?.error || {};
  const code = e.code ? ` (Meta code ${e.code}${e.error_subcode ? `/${e.error_subcode}` : ''})` : '';
  return `${e.error_user_msg || e.message || fallback}${code}`;
}

async function graphCall(version, path, { token, method = 'GET', json, params } = {}) {
  const url = new URL(`https://graph.facebook.com/${version}/${path}`);
  Object.entries(params || {}).forEach(([k, v]) => url.searchParams.set(k, v));
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(json ? { 'Content-Type': 'application/json' } : {}),
      },
      body: json ? JSON.stringify(json) : undefined,
    });
  } catch (e) {
    return { ok: false, data: { error: { message: `Could not reach Meta: ${e.message}` } } };
  }
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok && !data?.error, data };
}

/** Pure: validate the body the browser sends. */
export function parseFinishBody(body = {}) {
  const code = String(body.code || '').trim();
  const wabaId = String(body.wabaId || body.waba_id || '').trim();
  const phoneNumberId = String(body.phoneNumberId || body.phone_number_id || '').trim();
  if (code.length < 5) throw new EmbeddedSignupError('Meta did not return a signup code. Please try again.');
  if (!/^\d{5,30}$/.test(wabaId)) throw new EmbeddedSignupError('Meta did not return the WhatsApp Business Account. Please try again.');
  if (phoneNumberId && !/^\d{5,30}$/.test(phoneNumberId)) throw new EmbeddedSignupError('Invalid phone number id returned by Meta.');
  return { code, wabaId, phoneNumberId, coexistence: body.coexistence === true };
}

/** Pure: a 6-digit PIN (Meta requires exactly 6 digits). */
export function newTwoStepPin() {
  return String(crypto.randomInt(100000, 1000000));
}

/** Pure: verify token for this business's override callback. */
export function newWhatsAppVerifyToken() {
  return `lfg_wa_${crypto.randomBytes(18).toString('hex')}`;
}

export async function exchangeCode(code, cfg = whatsappEmbeddedConfig()) {
  if (!cfg.enabled) {
    throw new EmbeddedSignupError(`Connect with Facebook is not set up on this server (missing ${cfg.missing.join(', ')}).`, 400);
  }
  const r = await graphCall(cfg.graphVersion, 'oauth/access_token', {
    params: { client_id: cfg.appId, client_secret: cfg.appSecret, code },
  });
  if (!r.ok || !r.data?.access_token) throw new EmbeddedSignupError(`Could not complete WhatsApp signup: ${metaMessage(r.data, 'no token returned')}`);
  return r.data.access_token;
}

/**
 * Connect the number to `businessId`. `origin` is the public origin of the request (for the webhook URL).
 * Returns { whatsapp: <saved fields, no secrets>, warnings: string[] }.
 */
export async function completeEmbeddedSignup({ businessId, body, origin }) {
  const { code, wabaId, coexistence } = parseFinishBody(body);
  let { phoneNumberId } = parseFinishBody(body);
  const cfg = whatsappEmbeddedConfig();
  const token = await exchangeCode(code, cfg);
  const v = cfg.graphVersion;

  if (!phoneNumberId) {
    const list = await graphCall(v, `${wabaId}/phone_numbers`, { token, params: { fields: 'id,display_phone_number,verified_name' } });
    if (!list.ok) throw new EmbeddedSignupError(`Signup finished but the numbers could not be read: ${metaMessage(list.data, 'unknown error')}`, 502);
    const first = (list.data?.data || [])[0];
    if (!first?.id) throw new EmbeddedSignupError('Signup finished but no phone number was found on that WhatsApp account.');
    phoneNumberId = String(first.id);
  }

  const taken = await Business.findOne({
    _id: { $ne: businessId },
    'integrationCredentials.whatsapp.phoneNumberId': phoneNumberId,
    'integrationCredentials.whatsapp.enabled': true,
  }).select('_id').lean();
  if (taken) throw new EmbeddedSignupError('This phone number is already connected to another workspace.', 409);

  const info = await graphCall(v, phoneNumberId, {
    token,
    params: { fields: 'display_phone_number,verified_name,quality_rating,code_verification_status' },
  });
  if (!info.ok) throw new EmbeddedSignupError(`Signup finished but the number could not be read: ${metaMessage(info.data, 'unknown error')}`, 502);

  const warnings = [];
  const business = await Business.findById(businessId);
  if (!business) throw new EmbeddedSignupError('Workspace not found', 404);

  const existing = business.integrationCredentials?.whatsapp?.toObject?.() || business.integrationCredentials?.whatsapp || {};
  const verifyToken = newWhatsAppVerifyToken();
  const pin = coexistence ? null : newTwoStepPin();

  // Save first, so the verify token exists when Meta calls our webhook URL during the subscription.
  business.integrationCredentials = business.integrationCredentials || {};
  business.integrationCredentials.whatsapp = {
    ...existing,
    enabled: true,
    provider: 'meta',
    apiKey: encrypt(token),
    phoneNumberId,
    businessAccountId: wabaId,
    appId: cfg.appId,
    // The platform app signs webhooks with META_APP_SECRET (env); a secret saved by an earlier manual
    // connect belongs to the client's own app and would not match, so it is cleared.
    appSecret: undefined,
    verifyToken: encryptOnce(verifyToken),
    connectionType: coexistence ? 'coexistence' : 'embedded',
    twoStepPin: pin ? encrypt(pin) : existing.twoStepPin,
    displayNumber: info.data?.display_phone_number || existing.displayNumber,
    verifiedName: info.data?.verified_name || existing.verifiedName,
    qualityRating: info.data?.quality_rating ? String(info.data.quality_rating).toUpperCase() : existing.qualityRating,
    connectedAt: new Date(),
    lastVerified: new Date(),
  };
  business.markModified('integrationCredentials');
  await business.save();

  if (isPublicHttpsOrigin(origin)) {
    const sub = await ensureWabaSubscription({
      wabaId,
      token,
      callbackUrl: joinWebhookUrl(origin, businessWebhookPath(String(business._id))),
      verifyToken,
    });
    if (sub.state === 'failed') warnings.push(sub.error);
  } else {
    // Never point a live number at a developer machine; the app-level callback still receives events.
    const sub = await graphCall(v, `${wabaId}/subscribed_apps`, { token, method: 'POST' });
    if (!sub.ok) warnings.push(`Webhook subscription failed: ${metaMessage(sub.data, 'unknown error')}`);
    warnings.push(`Opened from ${origin}: incoming messages go to the Meta app's own callback URL until you press "Sync status" on the live site.`);
  }

  if (coexistence) {
    for (const [syncType, label] of [['smb_app_state_sync', 'Contacts'], ['history', 'Chat history']]) {
      const r = await graphCall(v, `${phoneNumberId}/smb_app_data`, {
        token, method: 'POST', json: { messaging_product: 'whatsapp', sync_type: syncType },
      });
      if (!r.ok) warnings.push(`${label} import from the WhatsApp Business app failed: ${metaMessage(r.data, 'unknown error')}`);
    }
  } else {
    const reg = await graphCall(v, `${phoneNumberId}/register`, {
      token, method: 'POST', json: { messaging_product: 'whatsapp', pin },
    });
    // 133016: registered too often recently, the number is already usable.
    if (!reg.ok && reg.data?.error?.code !== 133016) {
      warnings.push(`Number registration: ${metaMessage(reg.data, 'unknown error')}`);
    }
  }

  const saved = business.integrationCredentials.whatsapp;
  return {
    whatsapp: {
      phoneNumberId,
      businessAccountId: wabaId,
      displayNumber: saved.displayNumber,
      verifiedName: saved.verifiedName,
      connectionType: saved.connectionType,
    },
    warnings,
  };
}

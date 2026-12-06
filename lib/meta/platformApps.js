/**
 * The platform's own Meta apps, used by the "Connect with Facebook / Instagram" buttons.
 *
 * Everything comes from environment variables, so nothing is hard-coded and each deployment
 * (staging, production) can use its own Meta apps:
 *
 *   WhatsApp Embedded Signup   META_APP_ID, META_APP_SECRET, META_EMBEDDED_SIGNUP_CONFIG_ID (alias META_CONFIG_ID)
 *   Instagram Business Login   INSTAGRAM_APP_ID, INSTAGRAM_APP_SECRET, optional INSTAGRAM_REDIRECT_URI
 *   Both                       optional META_GRAPH_VERSION (default v21.0)
 *
 * When a value is missing the button explains what is missing and the manual credential form still works.
 */
import { isPublicHttpsOrigin } from '@/lib/meta/webhookUrls';

export const DEFAULT_GRAPH_VERSION = 'v21.0';

function env(name) {
  return String(process.env[name] || '').trim();
}

export function graphVersion() {
  const v = env('META_GRAPH_VERSION');
  return /^v\d+\.\d+$/.test(v) ? v : DEFAULT_GRAPH_VERSION;
}

/** Server-only: includes the secret. */
export function whatsappEmbeddedConfig() {
  const appId = env('META_APP_ID') || env('FACEBOOK_APP_ID');
  const appSecret = env('META_APP_SECRET');
  const configId = env('META_EMBEDDED_SIGNUP_CONFIG_ID') || env('META_CONFIG_ID');
  const missing = [];
  if (!appId) missing.push('META_APP_ID');
  if (!appSecret) missing.push('META_APP_SECRET');
  if (!configId) missing.push('META_EMBEDDED_SIGNUP_CONFIG_ID');
  return { enabled: missing.length === 0, appId, appSecret, configId, graphVersion: graphVersion(), missing };
}

/** Safe to send to the browser (no secret). */
export function publicWhatsappEmbeddedConfig() {
  const c = whatsappEmbeddedConfig();
  return { enabled: c.enabled, appId: c.appId || null, configId: c.configId || null, graphVersion: c.graphVersion, missing: c.missing };
}

/** Server-only: includes the secret. */
export function instagramLoginConfig() {
  const appId = env('INSTAGRAM_APP_ID');
  const appSecret = env('INSTAGRAM_APP_SECRET');
  const missing = [];
  if (!appId) missing.push('INSTAGRAM_APP_ID');
  if (!appSecret) missing.push('INSTAGRAM_APP_SECRET');
  return { enabled: missing.length === 0, appId, appSecret, missing };
}

/**
 * Public origin of the current request. The apex leadforgrow.com answers 308 and Meta does not follow
 * redirects, so it is mapped to www.
 */
export function requestOrigin(req) {
  const host = (req.headers.get('x-forwarded-host') || req.headers.get('host') || '').split(',')[0].trim();
  const proto = (req.headers.get('x-forwarded-proto') || (host.startsWith('localhost') ? 'http' : 'https')).split(',')[0].trim();
  const fixedHost = host === 'leadforgrow.com' ? 'www.leadforgrow.com' : host;
  return `${proto}://${fixedHost}`;
}

/** Where Instagram sends people back after they approve access. Must be listed in the Instagram app's redirect URIs. */
export function instagramRedirectUri(req) {
  const fixed = env('INSTAGRAM_REDIRECT_URI');
  if (fixed) return fixed;
  const base = (req ? requestOrigin(req) : env('NEXT_PUBLIC_APP_URL')).replace(/\/+$/, '');
  return `${base}/automation/settings/instagram/callback`;
}

export { isPublicHttpsOrigin };

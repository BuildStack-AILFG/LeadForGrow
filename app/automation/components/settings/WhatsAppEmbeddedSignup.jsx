'use client';

import { useEffect, useState } from 'react';
import { toast } from 'react-hot-toast';
import { RefreshCw, Smartphone, AlertTriangle } from 'lucide-react';
import { authFetch } from '@/lib/apiClient';
import { WhatsAppIcon } from '@/app/automation/components/chat/BrandIcons';

const SDK_SRC = 'https://connect.facebook.net/en_US/sdk.js';

/** Load and init the Facebook JS SDK once per page. */
function loadFacebookSdk(appId, version) {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined') return reject(new Error('No browser'));
    if (window.FB) {
      window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version });
      return resolve();
    }
    window.fbAsyncInit = () => {
      window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version });
      resolve();
    };
    if (document.querySelector(`script[src="${SDK_SRC}"]`)) return; // already loading; fbAsyncInit will resolve
    const s = document.createElement('script');
    s.src = SDK_SRC;
    s.async = true;
    s.defer = true;
    s.crossOrigin = 'anonymous';
    s.onerror = () => reject(new Error("Couldn't load the Facebook SDK (an ad blocker may be blocking it)."));
    document.body.appendChild(s);
  });
}

function isFacebookOrigin(origin) {
  try {
    return /(^|\.)facebook\.com$/.test(new URL(origin).hostname);
  } catch {
    return false;
  }
}

/**
 * "Connect with Facebook" — Meta's WhatsApp Embedded Signup. The client logs in with Facebook, picks or
 * creates a WhatsApp Business account and verifies their number; we finish the setup on the server.
 * The manual credential form on the same page stays available.
 */
export default function WhatsAppEmbeddedSignup({ connected, onConnected }) {
  const [config, setConfig] = useState(null);
  const [busy, setBusy] = useState(null); // 'embedded' | 'coexistence' | null
  const [warnings, setWarnings] = useState([]);

  useEffect(() => {
    authFetch('/api/business/settings/whatsapp-embedded')
      .then((r) => r.json())
      .then((d) => setConfig(d.success ? d.data : { enabled: false, missing: [] }))
      .catch(() => setConfig({ enabled: false, missing: [] }));
  }, []);

  const start = async (coexistence = false) => {
    if (!config?.enabled) return;
    setBusy(coexistence ? 'coexistence' : 'embedded');
    setWarnings([]);
    let sessionInfo = {};
    let businessAppFinish = false;
    const onMessage = (ev) => {
      if (!isFacebookOrigin(ev.origin)) return;
      try {
        const data = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data;
        if (data?.type !== 'WA_EMBEDDED_SIGNUP') return;
        if (data.event === 'FINISH' || data.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
          sessionInfo = data.data || {};
          // Trust Meta's event, not the button: the user may pick a new number in the Business-app flow.
          businessAppFinish = data.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING';
        }
      } catch { /* not our message */ }
    };
    window.addEventListener('message', onMessage);
    try {
      await loadFacebookSdk(config.appId, config.graphVersion);
      const extras = {
        setup: {},
        sessionInfoVersion: '3',
        ...(coexistence ? { featureType: 'whatsapp_business_app_onboarding' } : {}),
      };
      const code = await new Promise((resolve, reject) => {
        window.FB.login((r) => (r?.authResponse?.code ? resolve(r.authResponse.code) : reject(new Error('Signup was cancelled.'))), {
          config_id: config.configId,
          response_type: 'code',
          override_default_response_type: true,
          extras,
        });
      });
      // The FINISH message can arrive a moment after the login callback.
      for (let i = 0; i < 20 && !sessionInfo.waba_id; i++) await new Promise((r) => setTimeout(r, 250));
      if (!sessionInfo.waba_id) throw new Error("Meta didn't return the WhatsApp account details. Please try again.");

      const res = await authFetch('/api/business/settings/whatsapp-embedded', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          wabaId: sessionInfo.waba_id,
          phoneNumberId: sessionInfo.phone_number_id,
          coexistence: businessAppFinish,
        }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'Could not connect WhatsApp');
      setWarnings(data.data?.warnings || []);
      toast.success(`WhatsApp ${data.data?.whatsapp?.displayNumber || 'number'} connected`);
      onConnected?.();
    } catch (e) {
      toast.error(e.message || 'Could not connect WhatsApp');
    } finally {
      window.removeEventListener('message', onMessage);
      setBusy(null);
    }
  };

  return (
    <div className="bg-canvas dark:bg-slate-900 border border-line dark:border-slate-800 rounded-lg p-5 space-y-3">
      <div className="flex items-center gap-2">
        <WhatsAppIcon colored className="w-4 h-4" />
        <p className="text-sm font-semibold text-fg dark:text-slate-50">
          {connected ? 'Reconnect with Facebook' : 'Connect with Facebook (recommended)'}
        </p>
      </div>
      <p className="text-xs text-fg-tertiary dark:text-fg-tertiary">
        Log in with the Facebook account that manages your business, choose or create a WhatsApp Business account and
        verify your number. We set up the access token, webhooks and number registration for you, no copying IDs.
      </p>

      {config === null ? (
        <p className="text-xs text-fg-tertiary">Checking…</p>
      ) : config.enabled ? (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => start(false)}
            disabled={!!busy}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium bg-[#1877F2] text-white rounded-md hover:opacity-90 disabled:opacity-50"
          >
            {busy === 'embedded' ? <RefreshCw className="w-4 h-4 animate-spin" /> : <WhatsAppIcon className="w-4 h-4" />}
            Continue with Facebook
          </button>
          <button
            type="button"
            onClick={() => start(true)}
            disabled={!!busy}
            title="Keep using the WhatsApp Business app on your phone with the same number"
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium border border-line dark:border-slate-700 rounded-md hover:bg-subtle dark:hover:bg-slate-800/50 disabled:opacity-50"
          >
            {busy === 'coexistence' ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Smartphone className="w-4 h-4" />}
            Use my WhatsApp Business app number
          </button>
        </div>
      ) : (
        <p className="flex items-start gap-2 rounded border border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
          <AlertTriangle className="w-4 h-4 mt-px shrink-0" />
          <span>
            Not available yet: the platform administrator must set {(config.missing || []).join(', ') || 'the Meta app settings'} on
            the server. Until then, connect with credentials below.
          </span>
        </p>
      )}

      {warnings.length > 0 && (
        <ul className="space-y-1">
          {warnings.map((w) => (
            <li key={w} className="flex items-start gap-2 text-xs text-amber-700 dark:text-amber-300">
              <AlertTriangle className="w-3.5 h-3.5 mt-px shrink-0" /> {w}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

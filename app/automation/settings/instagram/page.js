'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import {
  ArrowLeft, RefreshCw, CheckCircle2, AlertTriangle, Unplug, ExternalLink, KeyRound, ChevronDown,
} from 'lucide-react';
import { InstagramIcon } from '@/app/automation/components/chat/BrandIcons';
import { authFetch } from '@/lib/apiClient';
import { toast } from 'react-hot-toast';
import { useConfirm } from '@/app/components/ConfirmProvider';
import ChannelCommentAutomations from '@/app/automation/components/settings/ChannelCommentAutomations';
import WebhookUrlField from '@/app/automation/components/settings/WebhookUrlField';
import { SHARED_WEBHOOK_PATH } from '@/lib/meta/webhookUrls';

function StatusRow({ label, value, ok }) {
  return (
    <div className="flex items-center justify-between py-2.5 border-b border-line dark:border-slate-800 last:border-0">
      <span className="text-sm text-fg-secondary dark:text-fg-tertiary">{label}</span>
      <span className={`text-sm font-medium flex items-center gap-1.5 ${ok ? 'text-accent-fg dark:text-accent-fg' : 'text-warning dark:text-amber-400'}`}>
        {ok ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
        {value}
      </span>
    </div>
  );
}

/**
 * Real check of which events Meta will actually deliver for this account. The
 * dashboard toggle alone isn't enough: each account must be subscribed too, or
 * DMs can work while comments never arrive.
 */
function WebhookEvents({ connected }) {
  const [state, setState] = useState({ loading: true, fields: [], error: '', required: ['comments', 'messages'] });
  const [enabling, setEnabling] = useState(false);

  const load = async () => {
    setState((s) => ({ ...s, loading: true }));
    try {
      const res = await authFetch('/api/business/settings/instagram-webhooks');
      const data = await res.json();
      setState({ loading: false, fields: data.data?.fields || [], error: data.data?.success === false ? data.data.error : '', required: data.data?.required || ['comments', 'messages'], events: data.data?.recentEvents || [] });
    } catch {
      setState((s) => ({ ...s, loading: false, error: 'Could not check Meta' }));
    }
  };
  useEffect(() => { if (connected) load(); }, [connected]);

  const enable = async () => {
    setEnabling(true);
    try {
      const res = await authFetch('/api/business/settings/instagram-webhooks', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        toast.success('Comment and message events enabled');
        setState((s) => ({ ...s, fields: data.data?.fields || s.fields, error: '' }));
      } else {
        toast.error(data.error || 'Meta rejected the request');
        setState((s) => ({ ...s, error: data.error || '' }));
      }
    } catch {
      toast.error('Failed to enable');
    } finally {
      setEnabling(false);
    }
  };

  if (!connected) return null;
  const missing = state.required.filter((f) => !state.fields.includes(f));
  // If Meta wouldn't let us read the list, we can't claim anything is missing — just offer the button.
  const unknown = !!state.error && state.fields.length === 0;

  return (
    <div className="bg-canvas dark:bg-slate-900 border border-line dark:border-slate-800 rounded-lg p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-fg dark:text-slate-50">Events from Instagram</p>
          <p className="text-xs text-fg-tertiary dark:text-fg-tertiary mt-0.5">Comments and DMs only reach LeadForGrow if this account is subscribed to them on Meta.</p>
        </div>
        <button type="button" onClick={load} title="Re-check" className="p-1.5 text-fg-tertiary hover:text-fg-secondary dark:hover:text-fg-disabled"><RefreshCw className={`w-4 h-4 ${state.loading ? 'animate-spin' : ''}`} /></button>
      </div>

      {!state.loading && !unknown && (
        <div className="mt-3 space-y-1">
          {state.required.map((f) => {
            const on = state.fields.includes(f);
            return <StatusRow key={f} label={f === 'comments' ? 'Comments on your posts' : 'Direct messages'} value={on ? 'Subscribed' : 'Not subscribed'} ok={on} />;
          })}
        </div>
      )}

      {!state.loading && (
        <p className="mt-2 text-meta text-fg-tertiary dark:text-fg-tertiary">
          {state.events?.length
            ? `Last event received: ${new Date(state.events[0].at).toLocaleString()} (${state.events[0].kind}, ${state.events[0].outcome === 'success' ? 'processed' : (state.events[0].step || state.events[0].outcome)})`
            : 'No comment or message event has reached LeadForGrow from Meta yet. If your Meta app is in Development mode, only accounts added as testers trigger events.'}
        </p>
      )}

      {state.error && <p className="mt-2 text-meta text-warning dark:text-amber-300 bg-warning-subtle dark:bg-amber-950/30 border border-warning/30 dark:border-amber-800 rounded-md p-2">{unknown ? `Couldn't read the current subscription (${state.error}). You can still enable it below.` : state.error}</p>}

      {(missing.length > 0 || unknown) && !state.loading && (
        <button type="button" onClick={enable} disabled={enabling} className="mt-3 inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-pink-600 text-white rounded-lg hover:bg-pink-700 disabled:opacity-50">
          {enabling ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />} Enable comment &amp; message events
        </button>
      )}
    </div>
  );
}

/** Read-only value with a Copy button (the business's own webhook verify token). */
function CopyValueField({ label, value }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked: the value is selectable in the box.
    }
  };
  return (
    <div className="space-y-2">
      <label className="block text-xs font-medium text-fg-secondary dark:text-fg-tertiary">{label}</label>
      <div className="flex items-stretch gap-2">
        <input
          readOnly
          value={value || 'Loading…'}
          onFocus={(e) => e.target.select()}
          aria-label={label}
          className="flex-1 min-w-0 px-3 py-2 text-xs font-mono border border-line dark:border-slate-700 rounded bg-subtle dark:bg-slate-800 text-fg dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-focus"
        />
        <button
          type="button"
          onClick={copy}
          disabled={!value}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-line dark:border-slate-700 rounded-md bg-canvas dark:bg-slate-900 text-fg-secondary dark:text-slate-200 hover:bg-subtle dark:hover:bg-slate-800 disabled:opacity-50"
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  );
}

export default function InstagramSettingsPage() {
  const confirm = useConfirm();
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ pageId: '', accessToken: '', username: '', appSecret: '' });
  // Instagram Business Login availability (server env INSTAGRAM_APP_ID / INSTAGRAM_APP_SECRET).
  const [oauth, setOauth] = useState(null);

  useEffect(() => {
    authFetch('/api/business/settings/instagram-oauth')
      .then((r) => r.json())
      .then((d) => setOauth(d.success ? d.data : { enabled: false, missing: [] }))
      .catch(() => setOauth({ enabled: false, missing: [] }));
  }, []);

  const load = async () => {
    setLoading(true);
    try {
      const res = await authFetch('/api/business/settings/instagram-status');
      const data = await res.json();
      if (data.success) setStatus(data.data);
    } catch {
      toast.error('Failed to load Instagram status');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  // "Connect with Instagram": fetch a fresh authorize URL (signed state) and send the person to Instagram.
  // Instagram returns them to /automation/settings/instagram/callback, which finishes the connection.
  const handleConnect = async () => {
    if (oauth && !oauth.enabled) {
      setManualOpen(true);
      toast.error(`Connect with Instagram is not set up on the server yet (${(oauth.missing || []).join(', ')}). Use the manual form.`);
      return;
    }
    setConnecting(true);
    try {
      const res = await authFetch('/api/business/settings/instagram-oauth');
      const data = await res.json();
      if (data.success && data.data?.authUrl) {
        window.location.href = data.data.authUrl;
        return;
      }
      toast.error(data.error || `Connect with Instagram is not set up (${(data.data?.missing || []).join(', ')})`);
    } catch {
      toast.error('Connect failed');
    }
    setConnecting(false);
  };

  const handleManualSave = async () => {
    if (!form.pageId.trim() || !form.accessToken.trim()) {
      toast.error('Page ID and Access Token are required');
      return;
    }
    setSaving(true);
    try {
      const res = await authFetch('/api/business/settings/instagram-connect', {
        method: 'PUT',
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (data.success) {
        toast.success('Instagram connected');
        setManualOpen(false);
        setForm({ pageId: '', accessToken: '', username: '', appSecret: '' });
        load();
      } else {
        toast.error(data.error || 'Failed to save');
      }
    } catch {
      toast.error('Failed to save');
    } finally {
      setSaving(false);
    }
  };

  const handleDisconnect = async () => {
    if (!(await confirm({
      title: 'Disconnect Instagram',
      message: 'LeadForGrow will stop reading and replying on this Instagram account: DMs and comments will no longer reach your inbox and automations will stop. Your existing leads and conversations are kept, and you can keep using Instagram normally in the app. Your automation rules stay saved but stay off until you reconnect.',
      confirmLabel: 'Disconnect',
      danger: true,
    }))) return;
    const res = await authFetch('/api/business/settings/instagram-connect', { method: 'DELETE' });
    const data = await res.json();
    if (data.success) {
      toast.success('Instagram disconnected');
      if (data.webhook?.attempted && !data.webhook?.success) {
        toast('Meta could not be told to stop sending events. Nothing will be processed here, but you can also remove LeadForGrow under Instagram > Settings > Apps and websites.', { duration: 9000 });
      }
      load();
    } else toast.error(data.error || 'Failed');
  };

  const ig = status?.instagram || {};

  return (
    <div className="max-w-2xl mx-auto space-y-6 p-4">
      <div className="flex items-center gap-3">
        <Link href="/automation/settings/integrations" className="p-2 rounded-lg hover:bg-muted dark:hover:bg-slate-800">
          <ArrowLeft className="w-4 h-4" />
        </Link>
        <div>
          <h1 className="text-page font-semibold text-fg">Instagram Direct</h1>
          <p className="text-xs text-fg-tertiary dark:text-fg-tertiary">Meta Instagram Messaging API</p>
        </div>
      </div>

      {loading ? (
        <div className="h-48 flex items-center justify-center"><div className="w-8 h-8 border-2 border-pink-600 border-t-transparent rounded-full animate-spin" /></div>
      ) : (
        <>
          <div className="bg-canvas dark:bg-slate-900 border border-line dark:border-slate-800 rounded-lg p-5">
            <div className="flex items-center gap-3 mb-4">
              {ig.profilePicture ? (
                <img src={ig.profilePicture} alt="" className="w-10 h-10 rounded-full" />
              ) : (
                <div className="w-10 h-10 rounded-lg bg-pink-50 dark:bg-pink-950/30 flex items-center justify-center">
                  <InstagramIcon className="w-5 h-5 text-pink-600 dark:text-pink-400" />
                </div>
              )}
              <div>
                <p className="font-semibold text-fg dark:text-slate-50">@{ig.username || 'Not connected'}</p>
                <p className="text-xs text-fg-tertiary dark:text-fg-tertiary">Page ID: {ig.pageId || '—'}</p>
              </div>
              <span className={`ml-auto text-xs font-medium px-2.5 py-1 rounded-full ${ig.enabled ? 'bg-pink-100 dark:bg-pink-900/30 text-pink-700 dark:text-pink-300' : 'bg-muted dark:bg-slate-800 text-fg-tertiary dark:text-fg-tertiary'}`}>
                {ig.enabled ? 'Connected' : 'Disconnected'}
              </span>
            </div>
            <StatusRow label="Authorization" value={ig.enabled ? 'Active' : 'Required'} ok={ig.enabled} />
            {ig.connectionType && (
              <StatusRow
                label="Connected via"
                value={ig.connectionType === 'oauth'
                  ? `Instagram login${ig.tokenExpiresAt ? ` (renews automatically, valid until ${new Date(ig.tokenExpiresAt).toLocaleDateString()})` : ''}`
                  : 'Credentials'}
                ok
              />
            )}
            <StatusRow label="Webhook status" value={ig.webhookStatus || 'pending'} ok={ig.webhookStatus === 'active'} />
            <StatusRow
              label="Message verification"
              value={ig.hasAppSecret || ig.platformAppSecret ? 'Secured' : 'App secret needed'}
              ok={!!(ig.hasAppSecret || ig.platformAppSecret)}
            />
            <StatusRow label="Last sync" value={ig.lastSyncAt ? new Date(ig.lastSyncAt).toLocaleString() : 'Never'} ok={!!ig.lastSyncAt} />
            <StatusRow label="DM receive" value={ig.enabled ? 'Enabled' : 'Disabled'} ok={ig.enabled} />
            <StatusRow label="DM send" value={ig.enabled ? 'Enabled' : 'Disabled'} ok={ig.enabled} />
          </div>

          {/* Instagram Business Login: the recommended way, no tokens or IDs to copy. */}
          <div className="bg-canvas dark:bg-slate-900 border border-line dark:border-slate-800 rounded-lg p-5 space-y-3">
            <div className="flex items-center gap-2">
              <InstagramIcon colored className="w-4 h-4" />
              <p className="text-sm font-semibold text-fg dark:text-slate-50">
                {ig.enabled ? 'Reconnect with Instagram' : 'Connect with Instagram (recommended)'}
              </p>
            </div>
            <p className="text-xs text-fg-tertiary dark:text-fg-tertiary">
              Log in to your Instagram professional account and approve access. We store the token, subscribe to messages and
              comments, and renew the token automatically before it expires.
            </p>
            {oauth === null ? (
              <p className="text-xs text-fg-tertiary">Checking…</p>
            ) : oauth.enabled ? (
              <button type="button" onClick={handleConnect} disabled={connecting} className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium bg-gradient-to-r from-[#F58529] via-[#DD2A7B] to-[#8134AF] text-white rounded-md hover:opacity-90 disabled:opacity-50">
                {connecting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <InstagramIcon className="w-4 h-4" />}
                {ig.enabled ? 'Reconnect with Instagram' : 'Continue with Instagram'}
              </button>
            ) : (
              <p className="flex items-start gap-2 rounded border border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
                <AlertTriangle className="w-4 h-4 mt-px shrink-0" />
                <span>
                  Not available yet: the platform administrator must set {(oauth.missing || []).join(', ') || 'the Instagram app settings'} on the
                  server and add <code className="text-meta break-all">{oauth.redirectUri}</code> as a valid OAuth redirect URI in the Instagram app.
                  Until then, connect manually below.
                </span>
              </p>
            )}
          </div>

          <WebhookEvents connected={!!ig.enabled} />

          <div className="bg-subtle dark:bg-slate-800/50 rounded-lg p-4 text-xs text-fg-secondary dark:text-fg-tertiary">
            <p className="font-medium text-fg dark:text-slate-200 mb-1">Setup requirements</p>
            <ul className="list-disc list-inside space-y-0.5">
              <li>Meta Business account with Instagram Professional account</li>
              <li>Instagram connected to a Facebook Page</li>
            </ul>
            <div className="mt-3">
              <WebhookUrlField
                path={status?.webhook?.businessId ? `${SHARED_WEBHOOK_PATH}?business=${status.webhook.businessId}` : SHARED_WEBHOOK_PATH}
                label="Webhook Callback URL"
              />
              <div className="mt-3">
                <CopyValueField label="Verify token" value={status?.webhook?.verifyToken || ''} />
                <p className="text-meta mt-2">
                  In Meta → your app → Instagram → Webhooks, paste the Callback URL and this Verify token, click
                  Verify and save, then subscribe to <code className="text-meta">messages</code> and <code className="text-meta">comments</code>.
                </p>
              </div>
            </div>
          </div>

          {/* Manual connect — paste a Page ID + Page Access Token. For when the
              Meta OAuth app isn't set up yet, and for testing. */}
          <div className="bg-canvas dark:bg-slate-900 border border-line dark:border-slate-800 rounded-lg overflow-hidden">
            <button
              type="button"
              onClick={() => setManualOpen((v) => !v)}
              className="w-full flex items-center gap-2 px-5 py-3.5 text-sm font-medium text-fg dark:text-slate-200 hover:bg-subtle dark:hover:bg-slate-800/50"
            >
              <KeyRound className="w-4 h-4 text-fg-tertiary dark:text-fg-tertiary" />
              Connect manually (Page ID + Access Token)
              <ChevronDown className={`w-4 h-4 ml-auto text-fg-tertiary transition-transform ${manualOpen ? 'rotate-180' : ''}`} />
            </button>
            {manualOpen && (
              <div className="px-5 pb-5 pt-1 space-y-3 border-t border-line dark:border-slate-800">
                <div>
                  <label className="block text-xs font-medium text-fg-secondary dark:text-fg-tertiary mb-1">Page ID <span className="text-danger">*</span></label>
                  <input
                    type="text"
                    value={form.pageId}
                    onChange={(e) => setForm((f) => ({ ...f, pageId: e.target.value }))}
                    placeholder="e.g. 17841400000000000"
                    className="w-full px-3 py-2 text-sm border border-line dark:border-slate-700 rounded-lg bg-subtle dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-pink-500/30 focus:border-pink-500"
                  />
                  <p className="text-meta text-fg-tertiary mt-1">The Facebook Page ID linked to your Instagram — webhook events match on this.</p>
                </div>
                <div>
                  <label className="block text-xs font-medium text-fg-secondary dark:text-fg-tertiary mb-1">Page Access Token <span className="text-danger">*</span></label>
                  <input
                    type="password"
                    value={form.accessToken}
                    onChange={(e) => setForm((f) => ({ ...f, accessToken: e.target.value }))}
                    placeholder="EAAG… (long-lived Page token)"
                    className="w-full px-3 py-2 text-sm border border-line dark:border-slate-700 rounded-lg bg-subtle dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-pink-500/30 focus:border-pink-500"
                    autoComplete="off"
                  />
                  <p className="text-meta text-fg-tertiary mt-1">Needs scopes: instagram_manage_messages, instagram_manage_comments. Used server-side only to send replies.</p>
                </div>
                <div>
                  <label className="block text-xs font-medium text-fg-secondary dark:text-fg-tertiary mb-1">Username <span className="text-fg-tertiary">(optional)</span></label>
                  <input
                    type="text"
                    value={form.username}
                    onChange={(e) => setForm((f) => ({ ...f, username: e.target.value }))}
                    placeholder="your_ig_handle"
                    className="w-full px-3 py-2 text-sm border border-line dark:border-slate-700 rounded-lg bg-subtle dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-pink-500/30 focus:border-pink-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-fg-secondary dark:text-fg-tertiary mb-1">
                    Instagram App Secret {!(ig.hasAppSecret || ig.platformAppSecret) && <span className="text-danger">*</span>}
                  </label>
                  <input
                    type="password"
                    value={form.appSecret}
                    onChange={(e) => setForm((f) => ({ ...f, appSecret: e.target.value }))}
                    placeholder={ig.hasAppSecret ? 'Saved. Leave blank to keep it' : 'Paste the Instagram app secret'}
                    className="w-full px-3 py-2 text-sm border border-line dark:border-slate-700 rounded-lg bg-subtle dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-pink-500/30 focus:border-pink-500"
                    autoComplete="off"
                  />
                  <p className="text-meta text-fg-tertiary mt-1">
                    Meta → your app → Instagram → API setup with Instagram login → <b>Instagram app secret</b> (not the Meta app secret).
                    We use it only to confirm incoming messages really come from Meta. Without it, Instagram messages are rejected.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleManualSave}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium bg-pink-600 text-white rounded-lg hover:bg-pink-700 disabled:opacity-50"
                >
                  {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                  {ig.enabled ? 'Update credentials' : 'Connect Instagram'}
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            {!ig.enabled ? (
              <button type="button" onClick={handleConnect} disabled={connecting} className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium bg-accent text-white rounded-md hover:opacity-90 disabled:opacity-50">
                <InstagramIcon className="w-4 h-4" /> Connect with Instagram
              </button>
            ) : (
              <>
                <button type="button" onClick={handleConnect} disabled={connecting} className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium border border-line dark:border-slate-700 rounded-md hover:bg-subtle dark:hover:bg-slate-800/50">
                  <RefreshCw className={`w-4 h-4 ${connecting ? 'animate-spin' : ''}`} /> Reconnect
                </button>
                <button type="button" onClick={handleDisconnect} className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-danger dark:text-red-400 border border-danger/30 dark:border-red-800 rounded-lg hover:bg-danger-subtle dark:hover:bg-red-950/30">
                  <Unplug className="w-4 h-4" /> Disconnect
                </button>
              </>
            )}
            <a href="https://developers.facebook.com/docs/messenger-platform/instagram" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 px-4 py-2 text-sm text-fg-secondary dark:text-fg-disabled border border-line dark:border-slate-700 rounded-md hover:bg-subtle dark:hover:bg-slate-800/50">
              <ExternalLink className="w-4 h-4" /> Meta docs
            </a>
          </div>

          <ChannelCommentAutomations
            channel="instagram"
            key={ig.enabled ? 'connected' : 'disconnected'}
            initialRules={ig.commentAutomations || []}
            connected={!!ig.enabled}
            aiReplyEnabled={!!ig.aiReplyEnabled}
            commentLeadMode={ig.commentLeadMode}
            safety={ig.safety}
          />
        </>
      )}
    </div>
  );
}

'use client';

/**
 * Calls — click-to-call, call log, missed calls and Exotel setup.
 * URL kept as /automation/call-integration (sidebar: Calls).
 */
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Copy, Check, Phone, PhoneCall, PhoneMissed, Settings2, RefreshCw, ExternalLink } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { authFetch } from '@/lib/apiClient';
import { useConfirm } from '@/app/components/ConfirmProvider';
import { useRealtime, REALTIME_EVENTS } from '@/app/automation/hooks/useRealtime';
import {
  Badge, Button, EmptyState, Input, MetricStrip, PageHeader, SegmentedControl, Switch, Tabs,
  TableFrame, Table, THead, Th, Tr, Td, TableSkeleton,
} from '@/app/components/ui';
import { DirectionIcon, RecordingPlayer, STATUS_META, formatDuration, formatWhen } from '../components/calls/callUi';
import { startCall } from '../components/calls/startCall';

const VIEWS = [
  { value: 'all', label: 'All' },
  { value: 'outgoing', label: 'Outgoing' },
  { value: 'incoming', label: 'Incoming' },
];

function CallsTable({ calls, loading, missed, onCallBack }) {
  if (loading) return <TableSkeleton rows={6} />;
  return (
    <>
      {/* Desktop */}
      <TableFrame className="hidden md:block">
        <Table>
          <THead>
            <Th width={44}><span className="sr-only">Type</span></Th>
            <Th>Contact</Th>
            <Th>Agent</Th>
            <Th>Status</Th>
            <Th align="right">Duration</Th>
            <Th>When</Th>
            <Th>Recording</Th>
            <Th>Notes</Th>
            {missed && <Th align="right"><span className="sr-only">Actions</span></Th>}
          </THead>
          <tbody>
            {calls.map((c) => {
              const meta = STATUS_META[c.status] || STATUS_META.queued;
              return (
                <Tr key={c.id}>
                  <Td><DirectionIcon call={c} /></Td>
                  <Td>
                    {c.lead?.id ? (
                      <Link href={`/automation/leads/${c.lead.id}`} className="font-medium text-fg hover:underline">{c.lead.name || c.customerNumber}</Link>
                    ) : <span className="font-medium text-fg">{c.customerNumber || 'Unknown'}</span>}
                    <div className="text-xs text-fg-tertiary tabular">{c.customerNumber}</div>
                  </Td>
                  <Td muted>{c.agent?.name || '—'}</Td>
                  <Td><Badge tone={meta.tone} dot>{meta.label}</Badge></Td>
                  <Td align="right" numeric>{formatDuration(c.durationSec)}</Td>
                  <Td muted className="whitespace-nowrap">{formatWhen(c.startedAt)}</Td>
                  <Td>{c.hasRecording ? <RecordingPlayer callId={c.id} compact /> : <span className="text-fg-tertiary">—</span>}</Td>
                  <Td muted className={`max-w-[220px] truncate ${!c.notes && c.error ? 'text-danger' : ''}`} title={c.notes || c.error || ''}>{c.notes || (c.status === 'failed' && c.error) || '—'}</Td>
                  {missed && (
                    <Td align="right">
                      {c.lead?.id && <Button size="sm" variant="primary" icon={Phone} onClick={() => onCallBack(c)}>Call back</Button>}
                    </Td>
                  )}
                </Tr>
              );
            })}
          </tbody>
        </Table>
      </TableFrame>

      {/* Mobile */}
      <ul className="space-y-2 md:hidden">
        {calls.map((c) => {
          const meta = STATUS_META[c.status] || STATUS_META.queued;
          return (
            <li key={c.id} className="rounded-lg border border-line bg-canvas p-3">
              <div className="flex items-start gap-3">
                <DirectionIcon call={c} className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    {c.lead?.id
                      ? <Link href={`/automation/leads/${c.lead.id}`} className="truncate font-medium text-fg">{c.lead.name || c.customerNumber}</Link>
                      : <span className="truncate font-medium text-fg">{c.customerNumber || 'Unknown'}</span>}
                    <Badge tone={meta.tone}>{meta.label}</Badge>
                  </div>
                  <p className="mt-0.5 text-xs text-fg-tertiary">{formatWhen(c.startedAt)} · {formatDuration(c.durationSec)}{c.agent?.name ? ` · ${c.agent.name}` : ''}</p>
                  {c.notes && <p className="mt-1 line-clamp-2 text-sm text-fg-secondary">{c.notes}</p>}
                  <div className="mt-2 flex flex-wrap gap-2">
                    {c.hasRecording && <RecordingPlayer callId={c.id} compact />}
                    {missed && c.lead?.id && <Button size="sm" variant="primary" icon={Phone} onClick={() => onCallBack(c)}>Call back</Button>}
                  </div>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function CopyField({ label, value }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try { await navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* text stays selectable */ }
  }
  return (
    <div>
      <p className="mb-1 text-sm font-medium text-fg">{label}</p>
      <div className="flex gap-2">
        <input readOnly value={value} onFocus={(e) => e.target.select()} className="min-w-0 flex-1 rounded border border-line bg-subtle px-2.5 py-2 font-mono text-xs text-fg" />
        <Button size="md" variant="secondary" icon={copied ? Check : Copy} onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>
      </div>
    </div>
  );
}

function Section({ title, description, children }) {
  return (
    <section className="grid gap-4 border-b border-line py-6 last:border-0 lg:grid-cols-[280px_1fr] lg:gap-10">
      <div>
        <h2 className="font-semibold text-fg">{title}</h2>
        {description && <p className="mt-1 text-sm text-fg-secondary">{description}</p>}
      </div>
      <div className="min-w-0 space-y-4">{children}</div>
    </section>
  );
}

function Setup({ settings, reload, onSaved }) {
  const confirm = useConfirm();
  const [form, setForm] = useState({ accountSid: settings.accountSid || '', apiKey: '', apiToken: '', subdomain: settings.subdomain || 'api.exotel.com' });
  const [editingKeys, setEditingKeys] = useState(!settings.connected);
  const [busy, setBusy] = useState('');
  const [myPhone, setMyPhone] = useState(settings.myPhone || '');
  const [team, setTeam] = useState([]);
  const [teamPhones, setTeamPhones] = useState({});
  const [customNumber, setCustomNumber] = useState('');

  useEffect(() => { setMyPhone(settings.myPhone || ''); }, [settings.myPhone]);
  useEffect(() => {
    setTeamPhones(Object.fromEntries((settings.agents || []).map((a) => [a.userId, a.phone])));
  }, [settings.agents]);
  useEffect(() => {
    if (!settings.canManage || !settings.connected) return;
    authFetch('/api/automation/team').then((r) => r.json()).then((j) => {
      if (j.success) setTeam((j.data || []).filter((m) => m.userId?._id));
    }).catch(() => {});
  }, [settings.canManage, settings.connected]);

  async function call(method, body, label) {
    setBusy(label);
    try {
      const res = await authFetch('/api/automation/telephony/exotel', {
        method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
      });
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'Something went wrong');
      onSaved(json.data);
      return json.data;
    } catch (err) {
      toast.error(err.message);
      return null;
    } finally {
      setBusy('');
    }
  }

  async function connect(e) {
    e.preventDefault();
    const data = await call('PUT', form, 'connect');
    if (data) { toast.success('Exotel connected'); setEditingKeys(false); setForm((f) => ({ ...f, apiKey: '', apiToken: '' })); }
  }

  async function disconnect() {
    const ok = await confirm({ title: 'Disconnect Exotel?', message: 'Click-to-call and call logging stop until you connect again. Your call history and recordings list are kept.', confirmLabel: 'Disconnect', danger: true });
    if (ok && await call('DELETE', null, 'disconnect')) { toast.success('Exotel disconnected'); setEditingKeys(true); }
  }

  const exophoneOptions = useMemo(() => [...new Set([...(settings.exophones || []), settings.defaultExophone].filter(Boolean))], [settings.exophones, settings.defaultExophone]);
  const teamDirty = useMemo(() => team.some((m) => (teamPhones[m.userId._id] || '') !== ((settings.agents || []).find((a) => a.userId === m.userId._id)?.phone || '')), [team, teamPhones, settings.agents]);

  return (
    <div className="rounded-lg border border-line bg-canvas px-4 sm:px-6">
      <Section title="Exotel account" description="Calls are placed and recorded through your own Exotel account. Find these under Settings → API in the Exotel dashboard.">
        {settings.connected && !editingKeys ? (
          <div className="flex flex-wrap items-center gap-3">
            <Badge tone="success" dot>Connected</Badge>
            <span className="text-sm text-fg-secondary">Account <span className="font-mono text-fg">{settings.accountSid}</span> · {settings.subdomain === 'api.in.exotel.com' ? 'Mumbai' : 'Singapore'} region</span>
            {settings.canManage && (
              <div className="flex gap-2">
                <Button size="sm" variant="secondary" onClick={() => setEditingKeys(true)}>Update keys</Button>
                <Button size="sm" variant="ghost" loading={busy === 'disconnect'} onClick={disconnect}>Disconnect</Button>
              </div>
            )}
          </div>
        ) : settings.canManage ? (
          <form onSubmit={connect} className="grid gap-3 sm:grid-cols-2">
            <Input label="Account SID" value={form.accountSid} onChange={(e) => setForm({ ...form, accountSid: e.target.value })} required autoComplete="off" />
            <label className="block text-sm font-medium text-fg">
              Region
              <select value={form.subdomain} onChange={(e) => setForm({ ...form, subdomain: e.target.value })} className="mt-1 w-full rounded border border-line bg-canvas px-2.5 py-2 text-sm text-fg">
                <option value="api.exotel.com">Singapore (api.exotel.com)</option>
                <option value="api.in.exotel.com">Mumbai (api.in.exotel.com)</option>
              </select>
            </label>
            <Input label="API key" value={form.apiKey} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} autoComplete="off" placeholder={settings.hasApiKey ? 'Saved — leave empty to keep' : ''} required={!settings.hasApiKey} />
            <Input label="API token" type="password" value={form.apiToken} onChange={(e) => setForm({ ...form, apiToken: e.target.value })} autoComplete="new-password" placeholder={settings.hasApiKey ? 'Saved — leave empty to keep' : ''} required={!settings.hasApiKey} />
            <div className="flex gap-2 sm:col-span-2">
              <Button type="submit" variant="primary" loading={busy === 'connect'}>{settings.connected ? 'Verify and save' : 'Connect Exotel'}</Button>
              {settings.connected && <Button variant="ghost" onClick={() => setEditingKeys(false)}>Cancel</Button>}
            </div>
            <p className="text-xs text-fg-tertiary sm:col-span-2">Keys are encrypted and never shown again. Need an account? Exotel requires KYC and a business number (ExoPhone) before calls can be placed.</p>
          </form>
        ) : (
          <p className="text-sm text-fg-secondary">Exotel isn&apos;t connected yet. Ask your workspace owner or admin to connect it.</p>
        )}
      </Section>

      {settings.connected && (
        <>
          <Section title="Business number" description="The ExoPhone your customers see when you call, and the number they call you on.">
            {settings.canManage ? (
              <div className="flex flex-wrap items-end gap-2">
                {exophoneOptions.length > 0 && (
                  <select aria-label="Business number" value={settings.defaultExophone} onChange={(e) => call('PATCH', { defaultExophone: e.target.value }, 'number')} className="rounded border border-line bg-canvas px-2.5 py-2 text-sm text-fg">
                    {!settings.defaultExophone && <option value="">Choose…</option>}
                    {exophoneOptions.map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                )}
                <Input aria-label="Add ExoPhone" placeholder="Type an ExoPhone, e.g. 08047112345" value={customNumber} onChange={(e) => setCustomNumber(e.target.value)} className="w-64" />
                <Button variant="secondary" disabled={!customNumber.trim()} loading={busy === 'number'} onClick={async () => { if (await call('PATCH', { defaultExophone: customNumber.trim() }, 'number')) setCustomNumber(''); }}>Use this number</Button>
              </div>
            ) : <p className="text-sm text-fg">{settings.defaultExophone || 'Not chosen yet'}</p>}
          </Section>

          <Section title="Your mobile number" description="When you click Call on a lead, Exotel rings this phone first, then connects the lead.">
            <div className="flex flex-wrap items-end gap-2">
              <Input aria-label="Your mobile number" type="tel" value={myPhone} onChange={(e) => setMyPhone(e.target.value)} placeholder="98765 43210" className="w-56" />
              <Button variant="primary" disabled={myPhone === (settings.myPhone || '')} loading={busy === 'me'} onClick={async () => { if (await call('PATCH', { myPhone }, 'me')) toast.success('Saved'); }}>Save</Button>
            </div>
          </Section>

          {settings.canManage && team.length > 0 && (
            <Section title="Team numbers" description="Each person's mobile. Incoming calls answered on these numbers are logged against that person.">
              <ul className="divide-y divide-line rounded border border-line">
                {team.map((m) => {
                  const u = m.userId;
                  const name = [u.firstName, u.lastName].filter(Boolean).join(' ') || u.email;
                  return (
                    <li key={u._id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0"><p className="truncate text-sm font-medium text-fg">{name}</p><p className="truncate text-xs text-fg-tertiary">{u.email}</p></div>
                      <Input aria-label={`Mobile number for ${name}`} type="tel" value={teamPhones[u._id] || ''} placeholder={u.phone || 'Mobile number'} onChange={(e) => setTeamPhones({ ...teamPhones, [u._id]: e.target.value })} className="sm:w-56" />
                    </li>
                  );
                })}
              </ul>
              <Button variant="primary" disabled={!teamDirty} loading={busy === 'team'} onClick={async () => {
                const agents = Object.entries(teamPhones).filter(([, p]) => p && p.trim()).map(([userId, phone]) => ({ userId, phone }));
                if (await call('PATCH', { agents }, 'team')) toast.success('Team numbers saved');
              }}>Save team numbers</Button>
            </Section>
          )}

          <Section title="Call recording" description="Recordings are stored by Exotel and played back here. Tell callers that calls may be recorded.">
            <Switch checked={settings.recordCalls} disabled={!settings.canManage} onChange={(v) => call('PATCH', { recordCalls: v }, 'record')} label="Record calls" />
          </Section>

          {settings.webhooks && (
            <Section title="Incoming and missed calls" description="Do this once in Exotel so calls to your business number are logged here.">
              <ol className="list-decimal space-y-1.5 pl-5 text-sm text-fg-secondary">
                <li>In Exotel open <strong className="text-fg">App Bazaar → Create</strong> and add these applets in order: <strong className="text-fg">Passthru → Connect → Passthru → Hangup</strong>.</li>
                <li>In both Passthru applets paste the URL below.</li>
                <li>In Connect, add your team&apos;s numbers (the same ones as above) and turn on call recording.</li>
                <li>Assign the flow to your ExoPhone. Calls placed from this CRM report back automatically — nothing else to set up.</li>
              </ol>
              <CopyField label="Passthru URL (incoming calls)" value={settings.webhooks.incoming} />
              <p className="text-xs text-fg-tertiary">
                {settings.lastEventAt ? `Last event from Exotel: ${formatWhen(settings.lastEventAt)}.` : 'No event received from Exotel yet.'} Keep this URL private — it contains your workspace&apos;s secret token.
              </p>
            </Section>
          )}
        </>
      )}
    </div>
  );
}

function CallsPageInner() {
  const router = useRouter();
  const search = useSearchParams();
  const [tab, setTab] = useState(search.get('tab') || 'log');
  const [view, setView] = useState('all');
  const [settings, setSettings] = useState(null);
  const [calls, setCalls] = useState([]);
  const [counts, setCounts] = useState({ all: 0, outgoing: 0, incoming: 0, missed: 0 });
  const [loading, setLoading] = useState(true);
  const [settingsError, setSettingsError] = useState(false);

  const loadSettings = useCallback(async () => {
    try {
      const res = await authFetch('/api/automation/telephony/exotel');
      const json = await res.json();
      if (!json.success) throw new Error();
      setSettings(json.data);
      setSettingsError(false);
      if (!json.data.connected && !search.get('tab')) setTab('setup');
    } catch {
      setSettingsError(true);
    }
  }, [search]);

  const loadCalls = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setLoading(true);
    try {
      const v = tab === 'missed' ? 'missed' : view;
      const res = await authFetch(`/api/automation/calls?view=${v}&limit=100`);
      const json = await res.json();
      if (json.success) { setCalls(json.data); setCounts(json.counts); }
    } catch { /* keep the old list */ } finally {
      setLoading(false);
    }
  }, [tab, view]);

  useEffect(() => { loadSettings(); }, [loadSettings]);
  useEffect(() => { if (tab !== 'setup') loadCalls(); }, [tab, view, loadCalls]);
  useEffect(() => {
    const onSaved = () => loadCalls({ quiet: true });
    window.addEventListener('lfg-call-saved', onSaved);
    return () => window.removeEventListener('lfg-call-saved', onSaved);
  }, [loadCalls]);
  useRealtime({ onEvent: (e) => { if (e?.type === REALTIME_EVENTS.CALL_UPDATED && tab !== 'setup') loadCalls({ quiet: true }); } });

  function changeTab(t) {
    setTab(t);
    router.replace(`/automation/call-integration${t === 'log' ? '' : `?tab=${t}`}`, { scroll: false });
  }

  const connected = !!settings?.connected;
  const metrics = [
    { label: 'Total calls', value: counts.all },
    { label: 'Outgoing', value: counts.outgoing },
    { label: 'Incoming', value: counts.incoming },
    { label: 'Missed', value: counts.missed },
  ];

  return (
    <div className="min-h-full bg-canvas">
      <PageHeader
        title="Calls"
        description="Call leads from your business number. Every call, recording and missed call is saved here and on the lead."
        meta={settings ? <Badge tone={connected ? 'success' : 'neutral'} dot>{connected ? `Exotel · ${settings.defaultExophone || 'no number chosen'}` : 'Not connected'}</Badge> : null}
        actions={tab !== 'setup' ? <Button variant="secondary" icon={RefreshCw} onClick={() => loadCalls()}>Refresh</Button> : null}
        tabs={(
          <Tabs
            ariaLabel="Calls"
            value={tab}
            onChange={changeTab}
            tabs={[
              { value: 'log', label: 'Call log', count: counts.all || undefined },
              { value: 'missed', label: 'Missed', count: counts.missed || undefined },
              { value: 'setup', label: 'Setup' },
            ]}
          />
        )}
      />

      <div className="mx-auto max-w-7xl space-y-5 px-4 py-5 sm:px-6">
        {settingsError && <p className="text-sm text-danger">Couldn&apos;t load the call settings. Refresh the page to try again.</p>}

        {tab === 'setup' ? (
          settings ? <Setup settings={settings} reload={loadSettings} onSaved={setSettings} /> : <TableSkeleton rows={4} />
        ) : (
          <>
            <MetricStrip metrics={metrics} loading={loading && !calls.length} />
            {tab === 'log' && <SegmentedControl ariaLabel="Call direction" value={view} onChange={setView} options={VIEWS} />}
            {!loading && calls.length === 0 ? (
              <EmptyState
                icon={tab === 'missed' ? PhoneMissed : PhoneCall}
                title={tab === 'missed' ? 'No missed calls' : connected ? 'No calls yet' : 'Connect your business number'}
                description={
                  tab === 'missed'
                    ? 'Calls to your business number that nobody answers show up here, so you can call back.'
                    : connected
                      ? 'Click Call on any lead. Your phone rings first, then the lead — the call, its recording and your notes land here.'
                      : 'Connect Exotel to call leads in one click and keep every call, recording and missed call in the CRM.'
                }
                action={!connected ? <Button variant="primary" icon={Settings2} onClick={() => changeTab('setup')}>Set up calling</Button> : <Link href="/automation/leads" className="inline-flex items-center gap-1 text-sm font-medium text-accent hover:underline">Go to leads <ExternalLink className="h-3.5 w-3.5" /></Link>}
              />
            ) : (
              <CallsTable calls={calls} loading={loading && !calls.length} missed={tab === 'missed'} onCallBack={(c) => startCall(c.lead.id, c.customerNumber)} />
            )}
          </>
        )}
      </div>
    </div>
  );
}

export default function CallsPage() {
  return (
    <Suspense fallback={null}>
      <CallsPageInner />
    </Suspense>
  );
}

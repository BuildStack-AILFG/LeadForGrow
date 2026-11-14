'use client';

/**
 * "Calling …" panel for click-to-call through Exotel.
 * Exotel rings the agent's own mobile first, then the lead — the conversation happens on the
 * phone. This panel follows the call live (realtime CALL_UPDATED events, with a slow poll as a
 * fallback) and then asks for notes, outcome and an optional follow-up.
 */
import { useCallback, useEffect, useState } from 'react';
import { Phone, PhoneOff, X, Smartphone } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { authFetch } from '@/lib/apiClient';
import { localInputToISO } from '@/lib/dates/localDateTime';
import { useRealtime, REALTIME_EVENTS } from '@/app/automation/hooks/useRealtime';
import { Badge, Button, Textarea } from '@/app/components/ui';
import { FINAL, OUTCOMES, STATUS_META, formatDuration } from './calls/callUi';

export default function LiveDialer({ callData, onHangup }) {
  const [call, setCall] = useState(callData);
  const [notes, setNotes] = useState('');
  const [outcome, setOutcome] = useState('');
  const [followUpTime, setFollowUpTime] = useState('');
  const [saving, setSaving] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const isFinal = FINAL.includes(call.status);

  const refresh = useCallback(async () => {
    try {
      const res = await authFetch(`/api/automation/calls/${callData.id}`);
      const json = await res.json();
      if (json.success) setCall((c) => ({ ...c, ...json.data }));
    } catch { /* keep last state */ }
  }, [callData.id]);

  useRealtime({
    onEvent: (e) => {
      if (e?.type === REALTIME_EVENTS.CALL_UPDATED && e.data?.callId === callData.id) {
        setCall((c) => ({ ...c, status: e.data.status, durationSec: e.data.durationSec, hasRecording: e.data.hasRecording }));
      }
    },
  });

  useEffect(() => {
    if (isFinal) { setShowForm(true); return undefined; }
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [isFinal, refresh]);

  async function save() {
    setSaving(true);
    try {
      const body = { notes, outcome: outcome || null };
      if (followUpTime) body.followUpAt = localInputToISO(followUpTime);
      const res = await authFetch(`/api/automation/calls/${callData.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'Could not save');
      toast.success(followUpTime ? 'Call saved and follow-up scheduled' : 'Call saved');
      window.dispatchEvent(new CustomEvent('lfg-call-saved', { detail: { callId: callData.id, leadId: call.lead?.id } }));
      onHangup();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  const meta = STATUS_META[call.status] || STATUS_META.queued;
  const name = call.lead?.name || call.customerNumber || 'Lead';

  return (
    <div role="dialog" aria-label={`Call with ${name}`} className="fixed bottom-4 right-4 z-[60] w-[min(360px,calc(100vw-2rem))] rounded-lg border border-line bg-canvas shadow-xl">
      <div className="flex items-start gap-3 border-b border-line p-4">
        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${isFinal ? 'bg-muted text-fg-secondary' : 'bg-accent text-on-brand'}`}>
          {isFinal ? <PhoneOff className="h-5 w-5" /> : <Phone className="h-5 w-5 animate-pulse" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-fg">{name}</p>
          <p className="truncate text-sm text-fg-secondary">{call.lead?.phone || call.customerNumber}</p>
          <div className="mt-1.5 flex items-center gap-2">
            <Badge tone={meta.tone} dot>{meta.label}</Badge>
            {call.durationSec > 0 && <span className="text-xs tabular text-fg-tertiary">{formatDuration(call.durationSec)}</span>}
          </div>
        </div>
        <button type="button" onClick={onHangup} aria-label="Close" className="rounded p-1 text-fg-tertiary hover:bg-subtle hover:text-fg"><X className="h-4 w-4" /></button>
      </div>

      {!showForm ? (
        <div className="space-y-3 p-4">
          <p className="flex gap-2 text-sm text-fg-secondary">
            <Smartphone className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
            Your phone will ring first. Pick up, and we connect you to {name} from the business number.
          </p>
          <Button variant="secondary" size="sm" onClick={() => setShowForm(true)}>Add notes now</Button>
        </div>
      ) : (
        <div className="space-y-3 p-4">
          <label className="block text-sm font-medium text-fg">
            Outcome
            <select value={outcome} onChange={(e) => setOutcome(e.target.value)} className="mt-1 w-full rounded border border-line bg-canvas px-2.5 py-2 text-sm text-fg">
              <option value="">Choose…</option>
              {OUTCOMES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <Textarea label="Notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What did you discuss?" />
          <label className="block text-sm font-medium text-fg">
            Follow-up (optional)
            <input type="datetime-local" value={followUpTime} onChange={(e) => setFollowUpTime(e.target.value)} className="mt-1 w-full rounded border border-line bg-canvas px-2.5 py-2 text-sm text-fg" />
          </label>
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" size="sm" onClick={onHangup}>Skip</Button>
            <Button variant="primary" size="sm" loading={saving} onClick={save}>Save call</Button>
          </div>
        </div>
      )}
    </div>
  );
}

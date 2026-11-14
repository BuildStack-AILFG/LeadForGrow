'use client';

import { useEffect, useRef, useState } from 'react';
import { PhoneIncoming, PhoneMissed, PhoneOutgoing, Play, Pause, Loader2 } from 'lucide-react';
import { authFetch } from '@/lib/apiClient';

export const STATUS_META = {
  queued: { label: 'Connecting', tone: 'info' },
  ringing: { label: 'Ringing', tone: 'info' },
  in_progress: { label: 'On call', tone: 'accent' },
  completed: { label: 'Answered', tone: 'success' },
  busy: { label: 'Busy', tone: 'warning' },
  no_answer: { label: 'Not answered', tone: 'warning' },
  failed: { label: 'Failed', tone: 'danger' },
  canceled: { label: 'Cancelled', tone: 'neutral' },
  missed: { label: 'Missed', tone: 'danger' },
};

export const FINAL = ['completed', 'busy', 'no_answer', 'failed', 'canceled', 'missed'];

export const OUTCOMES = [
  { value: 'interested', label: 'Interested' },
  { value: 'call_back', label: 'Asked to call back' },
  { value: 'not_interested', label: 'Not interested' },
  { value: 'no_answer', label: 'Did not pick up' },
  { value: 'wrong_number', label: 'Wrong number' },
  { value: 'other', label: 'Other' },
];

export function formatDuration(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  if (!s) return '—';
  const m = Math.floor(s / 60);
  return m ? `${m}:${String(s % 60).padStart(2, '0')}` : `0:${String(s).padStart(2, '0')}`;
}

export function formatWhen(d) {
  if (!d) return '';
  const date = new Date(d);
  const today = new Date();
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (date.toDateString() === today.toDateString()) return `Today, ${time}`;
  const y = new Date(today); y.setDate(today.getDate() - 1);
  if (date.toDateString() === y.toDateString()) return `Yesterday, ${time}`;
  return `${date.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`;
}

export function DirectionIcon({ call, className = 'h-4 w-4' }) {
  if (call.direction === 'inbound' && call.status === 'missed') return <PhoneMissed className={`${className} text-danger`} aria-label="Missed call" />;
  if (call.direction === 'inbound') return <PhoneIncoming className={`${className} text-info`} aria-label="Incoming call" />;
  return <PhoneOutgoing className={`${className} text-accent`} aria-label="Outgoing call" />;
}

/** Loads the recording through the authenticated API (the provider URL is never exposed). */
export function RecordingPlayer({ callId, compact = false }) {
  const [src, setSrc] = useState(null);
  const [state, setState] = useState('idle'); // idle | loading | ready | error
  const [playing, setPlaying] = useState(false);
  const audio = useRef(null);

  useEffect(() => () => { if (src) URL.revokeObjectURL(src); }, [src]);

  async function load() {
    if (state === 'loading') return;
    if (src) { audio.current?.play(); return; }
    setState('loading');
    try {
      const res = await authFetch(`/api/automation/calls/${callId}/recording`);
      if (!res.ok) throw new Error();
      const url = URL.createObjectURL(await res.blob());
      setSrc(url);
      setState('ready');
      setTimeout(() => audio.current?.play(), 0);
    } catch {
      setState('error');
    }
  }

  if (state === 'error') return <span className="text-xs text-fg-tertiary">Recording unavailable</span>;
  if (!src || compact) {
    return (
      <>
        <button
          type="button"
          onClick={() => (playing ? audio.current?.pause() : load())}
          className="inline-flex items-center gap-1.5 rounded border border-line px-2 py-1 text-xs font-medium text-fg-secondary hover:bg-subtle"
          aria-label={playing ? 'Pause recording' : 'Play recording'}
        >
          {state === 'loading' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          {playing ? 'Pause' : 'Play'}
        </button>
        {src && <audio ref={audio} src={src} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} className="hidden" />}
      </>
    );
  }
  return <audio ref={audio} src={src} controls className="h-9 w-full max-w-xs" />;
}

'use client';

import { useState, useEffect, useRef } from 'react';
import { Send, MessageSquare, Clock, Phone } from 'lucide-react';
import { authFetch } from '@/lib/apiClient';
import Badge from '@/app/components/ui/Badge';
import { DirectionIcon, RecordingPlayer, STATUS_META, formatDuration, formatWhen } from '../../calls/callUi';
import Link from 'next/link';
import WarningNote from '@/app/components/ui/WarningNote';
import { WhatsAppIcon, InstagramIcon, FacebookIcon, GmailIcon } from '../../chat/BrandIcons';
import { CHANNEL_LABELS, getMessageChannels, getPrimaryChannel, getReplyChannels, getReplyWindow, formatWindowLeft } from './leadChannels';

const CHANNEL_ICONS = {
  whatsapp: WhatsAppIcon,
  instagram: InstagramIcon,
  facebook: FacebookIcon,
  email: GmailIcon,
};

// "a WhatsApp" / "an Instagram" / "an Email"
const withArticle = (label) => `${/^[AEIOU]/i.test(label) ? 'an' : 'a'} ${label}`;

export function ChannelMark({ channel, className = 'w-3.5 h-3.5' }) {
  const Icon = CHANNEL_ICONS[channel];
  return Icon ? <Icon colored className={className} /> : null;
}

/**
 * The lead's message thread. Shows every channel the lead has talked to us on (each message is tagged with
 * its own channel) and sends replies on the channel picked in the composer — defaulting to the channel of
 * the latest message, so an Instagram lead's reply goes out as an Instagram DM, not WhatsApp.
 * `onSend(text, channel)` does the actual sending.
 */
export default function LeadWhatsAppPanel({ lead, messages = [], onSend, sending, draft = null }) {
  const [text, setText] = useState('');
  const [picked, setPicked] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  const bottomRef = useRef(null);

  // A quick template picked on the profile card lands in the composer.
  useEffect(() => {
    if (draft?.text) setText(draft.text);
  }, [draft]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const visible = messages.filter((m) => !m.isInternal);
  const threadChannels = getMessageChannels(visible);
  const replyChannels = getReplyChannels(lead, visible);
  const primary = getPrimaryChannel(lead, visible);
  const channel = picked && replyChannels.includes(picked) ? picked : (replyChannels.includes(primary) ? primary : replyChannels[0] || primary);
  const multi = threadChannels.length > 1;
  const replyWindow = getReplyWindow(visible, channel, now);
  // Meta rejects Instagram/Messenger DMs outside 24h, so don't offer a send that can only fail.
  // (WhatsApp keeps sending: the send route can fall back to templates.)
  const sendBlocked = replyWindow.state === 'closed' && channel !== 'whatsapp';
  const title = multi ? 'Conversation' : `${CHANNEL_LABELS[threadChannels[0] || channel]} conversation`;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!text.trim() || sending || sendBlocked) return;
    const ok = await onSend(text.trim(), channel);
    if (ok) setText('');
  };

  return (
    <div className="flex flex-col flex-1 min-h-[560px] max-h-[80vh]">
      <div className="flex items-center justify-between pb-3 mb-3 border-b border-line dark:border-slate-800">
        <p className="text-sm font-medium text-fg-secondary dark:text-fg-disabled flex items-center gap-2">
          <ChannelMark channel={threadChannels[0] || channel} className="w-4 h-4" />
          {title}
        </p>
        <Link
          href={`/automation/chat?leadId=${lead._id}`}
          className="text-xs font-medium text-accent-fg dark:text-accent-fg hover:underline"
        >
          Open full inbox →
        </Link>
      </div>

      <div className="flex-1 overflow-y-auto space-y-3 pr-1">
        {visible.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-center py-12">
            <MessageSquare className="w-10 h-10 text-fg-disabled mb-2" />
            <p className="text-sm text-fg-tertiary dark:text-fg-tertiary">No messages yet</p>
            <p className="text-xs text-fg-tertiary mt-1 max-w-xs">Send {withArticle(CHANNEL_LABELS[channel])} message to start the conversation.</p>
          </div>
        ) : (
          visible.map((msg, idx) => (
            <div key={msg._id || idx} className={`flex ${msg.direction === 'outgoing' ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[85%] min-w-0 px-3.5 py-2.5 rounded text-sm ${
                  msg.direction === 'outgoing'
                    ? 'bg-accent text-white rounded-tr-sm'
                    : 'bg-muted dark:bg-slate-800 text-fg dark:text-slate-100 rounded-tl-sm border border-line dark:border-slate-700'
                }`}
              >
                <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{msg.content?.body || msg.text}</p>
                <p className={`text-meta mt-1 flex items-center gap-1 ${msg.direction === 'outgoing' ? 'text-teal-100 justify-end' : 'text-fg-tertiary'}`}>
                  {multi && <ChannelMark channel={msg.channel} className="w-3 h-3" />}
                  {msg.timestamp ? new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}
                </p>
              </div>
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>

      <form onSubmit={handleSubmit} className="pt-3 mt-auto border-t border-line dark:border-slate-800 space-y-2">
        {replyWindow.state === 'open' && (
          <p className={`text-xs flex items-center gap-1.5 ${replyWindow.msLeft < 3 * 3600_000 ? 'text-warning dark:text-amber-400' : 'text-fg-tertiary dark:text-fg-tertiary'}`}>
            <Clock className="w-3.5 h-3.5" />
            Reply window: {formatWindowLeft(replyWindow.msLeft)} left
          </p>
        )}
        {replyWindow.state === 'closed' && (
          <WarningNote>
            {channel === 'whatsapp'
              ? 'The 24-hour window has closed. Free-text WhatsApp messages may be rejected, so use a template.'
              : `The 24-hour window has closed. ${CHANNEL_LABELS[channel]} only allows replies within 24 hours of the customer's last message. You can reply again once they message you.`}
          </WarningNote>
        )}
        {replyChannels.length > 1 && (
          <div className="flex items-center gap-1.5 text-xs text-fg-tertiary dark:text-fg-tertiary">
            <span>Reply via</span>
            {replyChannels.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setPicked(c)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded border transition-colors ${
                  c === channel
                    ? 'border-accent text-accent-fg dark:text-accent-fg bg-accent-subtle dark:bg-teal-950/30'
                    : 'border-line dark:border-slate-700 hover:bg-subtle dark:hover:bg-slate-800'
                }`}
              >
                <ChannelMark channel={c} className="w-3 h-3" />
                {CHANNEL_LABELS[c]}
              </button>
            ))}
          </div>
        )}
        <div className="flex gap-2">
          <textarea
            rows={1}
            value={text}
            onChange={(e) => setText(e.target.value)}
            disabled={sendBlocked}
            placeholder={sendBlocked ? 'Reply window closed' : `Type ${withArticle(CHANNEL_LABELS[channel])} message...`}
            className="flex-1 text-sm px-3 py-2.5 border border-line dark:border-slate-700 rounded bg-canvas dark:bg-slate-900 resize-none focus:outline-none focus:ring-2 focus:ring-focus"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit(e);
              }
            }}
          />
          <button
            type="submit"
            disabled={!text.trim() || sending || sendBlocked}
            className="p-2.5 rounded bg-accent text-white disabled:opacity-40 hover:bg-accent-hover flex-shrink-0"
          >
            <Send className="w-4 h-4" />
          </button>
        </div>
      </form>
    </div>
  );
}

export function LeadCallsTab({ leadId, phone, onCall }) {
  // Real call history from the call log (Exotel). Recordings play through the authenticated API.
  const [calls, setCalls] = useState(null);
  useEffect(() => {
    if (!leadId) return undefined;
    let alive = true;
    const load = () => authFetch(`/api/automation/calls?leadId=${leadId}&limit=50`)
      .then((r) => r.json())
      .then((j) => { if (alive) setCalls(j.success ? j.data : []); })
      .catch(() => { if (alive) setCalls([]); });
    load();
    const onSaved = (e) => { if (!e.detail?.leadId || e.detail.leadId === String(leadId)) load(); };
    window.addEventListener('lfg-call-saved', onSaved);
    return () => { alive = false; window.removeEventListener('lfg-call-saved', onSaved); };
  }, [leadId]);

  if (calls === null) return <p className="py-12 text-center text-sm text-fg-tertiary">Loading calls…</p>;
  if (!calls.length) {
    return (
      <div className="py-12 text-center">
        <p className="text-sm text-fg-tertiary">No calls with this lead yet.</p>
        {phone && onCall && (
          <button type="button" onClick={onCall} className="mt-3 inline-flex items-center gap-1.5 rounded bg-accent px-3 py-1.5 text-sm font-medium text-on-brand hover:bg-accent-hover">
            <Phone className="h-4 w-4" /> Call {phone}
          </button>
        )}
      </div>
    );
  }

  return (
    <ul className="max-h-[560px] space-y-3 overflow-y-auto">
      {calls.map((call) => {
        const meta = STATUS_META[call.status] || STATUS_META.queued;
        return (
          <li key={call.id} className="rounded border border-line p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="flex items-center gap-2 text-sm font-medium text-fg">
                <DirectionIcon call={call} />
                {call.direction === 'outbound' ? 'Outgoing call' : call.status === 'missed' ? 'Missed call' : 'Incoming call'}
                <Badge tone={meta.tone}>{meta.label}</Badge>
              </p>
              <span className="text-xs tabular-nums text-fg-tertiary">{formatWhen(call.startedAt)} · {formatDuration(call.durationSec)}</span>
            </div>
            {call.agent?.name && <p className="mt-1 text-xs text-fg-tertiary">By {call.agent.name}</p>}
            {call.status === 'failed' && call.error && <p className="mt-1 text-xs text-danger">{call.error}</p>}
            {call.notes && <p className="mt-2 text-sm text-fg-secondary">{call.notes}</p>}
            {call.hasRecording && <div className="mt-2"><RecordingPlayer callId={call.id} /></div>}
          </li>
        );
      })}
    </ul>
  );
}

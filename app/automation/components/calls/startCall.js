'use client';

import { toast } from 'react-hot-toast';
import { authFetch } from '@/lib/apiClient';

/**
 * Click-to-call a lead. With Exotel connected, the server rings the agent's phone and then the
 * lead, and the "Calling…" panel (GlobalDialer) opens. Otherwise — or on any failure — the
 * phone's dialpad opens with the lead's number, as before.
 */
export async function startCall(leadId, phone) {
  const dial = (n) => { if (n) window.location.href = `tel:${n}`; };
  try {
    const res = await authFetch('/api/automation/calls/initiate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leadId }),
    });
    const json = await res.json();
    if (json.success) {
      window.dispatchEvent(new CustomEvent('lfg-initiate-call', { detail: json.data }));
      return true;
    }
    // "Not connected" is the normal state for workspaces without Exotel — just open the dialpad.
    if (json.error && json.code !== 'not_connected') toast(json.error);
    dial(json.phone || phone);
  } catch {
    dial(phone);
  }
  return false;
}

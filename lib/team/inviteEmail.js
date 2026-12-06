/**
 * Welcome email for a newly added team member, with their login details.
 *
 * Sent from the workspace's own mailbox when one is connected (legacy business SMTP, the owner's default
 * mailbox, or any active mailbox), so it comes from the company's domain; otherwise from the platform
 * sender (Resend, RESEND_API_KEY). The temporary password must be changed at first login
 * (User.mustRotatePassword), so the emailed password stops working once it has been used.
 */
import crypto from 'crypto';
import EmailAccount from '@/models/omnichannel/EmailAccount';
import { sendBusinessEmail } from '@/lib/businessMailer';
import { createTransporterForAccount, formatFromHeader } from '@/lib/omnichannel/mailerFromAccount';
import { sendResendEmail } from '@/lib/resend';
import { evaluatePassword } from '@/lib/security/passwordPolicy';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** A random password that passes the password policy (upper, lower, digit, symbol, 14 chars). */
export function generateTempPassword(email = '') {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789', '!@#$%&*?'];
  const all = sets.join('');
  for (let attempt = 0; attempt < 20; attempt++) {
    const chars = sets.map((s) => s[crypto.randomInt(s.length)]);
    while (chars.length < 14) chars.push(all[crypto.randomInt(all.length)]);
    for (let i = chars.length - 1; i > 0; i--) {
      const j = crypto.randomInt(i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    const pw = chars.join('');
    if (evaluatePassword(pw, { email }).ok) return pw;
  }
  return `Lfg!${crypto.randomBytes(8).toString('hex')}9A`;
}

/** Pure: subject, html and text for the invite. `password` null means an existing account (no password sent). */
export function buildInviteEmail({ businessName, inviterName, firstName, email, password, loginUrl, roleLabel }) {
  const company = businessName || 'your team';
  const greeting = firstName ? `Hi ${firstName},` : 'Hi,';
  const subject = `You've been added to ${company} on LeadForGrow`;
  const intro = `${inviterName ? `${inviterName} added you` : 'You have been added'} to ${company}'s workspace${roleLabel ? ` as ${roleLabel}` : ''}.`;
  const credsText = password
    ? `Email: ${email}\nTemporary password: ${password}\n\nYou will be asked to choose your own password when you first sign in.`
    : `Sign in with your existing LeadForGrow account (${email}).`;

  const credsHtml = password
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:20px 0;border:1px solid #E5E7EB;border-radius:8px;width:100%;background:#F8F9FA">
        <tr><td style="padding:14px 18px;font-size:14px;color:#475569">Email</td><td style="padding:14px 18px;font-size:14px;color:#0f172a;font-weight:600">${esc(email)}</td></tr>
        <tr><td style="padding:0 18px 14px;font-size:14px;color:#475569">Temporary password</td><td style="padding:0 18px 14px;font-size:15px;color:#0f172a;font-weight:700;font-family:Menlo,Consolas,monospace">${esc(password)}</td></tr>
      </table>
      <p style="font-size:13px;color:#64748b">You will be asked to choose your own password when you first sign in. Don't share this email.</p>`
    : `<p style="font-size:15px;color:#475569">Sign in with your existing LeadForGrow account (<b>${esc(email)}</b>). The workspace will be available after you log in.</p>`;

  const html = `<div style="font-family:Inter,system-ui,Segoe UI,Arial,sans-serif;max-width:600px;margin:0 auto;padding:32px 20px;color:#1e293b">
    <h1 style="font-size:22px;font-weight:700;color:#0f172a;margin:0 0 12px">Welcome to ${esc(company)}</h1>
    <p style="font-size:15px;color:#475569;margin:0 0 6px">${esc(greeting)}</p>
    <p style="font-size:15px;color:#475569;margin:0">${esc(intro)}</p>
    ${credsHtml}
    <a href="${esc(loginUrl)}" style="display:inline-block;margin:12px 0 20px;padding:12px 24px;background:#1D4B3E;color:#ffffff;border-radius:6px;font-weight:600;text-decoration:none">Sign in to LeadForGrow</a>
    <p style="font-size:12px;color:#94a3b8">If you weren't expecting this, you can ignore this email or tell ${esc(company)}.</p>
  </div>`;

  const text = `${greeting}\n\n${intro}\n\n${credsText}\n\nSign in: ${loginUrl}\n`;
  return { subject, html, text };
}

/** Send `mail` ({ to, subject, html, text }) for `business`. Returns { success, via, error? }. Never throws. */
export async function sendWorkspaceEmail(business, mail) {
  const errors = [];
  try {
    if (business.integrationCredentials?.email?.enabled) {
      const r = await sendBusinessEmail(business, mail);
      if (r?.success !== false) return { success: true, via: 'business_smtp' };
      errors.push(r?.error || 'business SMTP failed');
    }
  } catch (e) {
    errors.push(e.message);
  }
  try {
    const active = { businessId: business._id, status: 'active' };
    const account = (business.ownerId && await EmailAccount.findOne({ ...active, userId: business.ownerId, isDefault: true }))
      || await EmailAccount.findOne(active).sort({ isDefault: -1, createdAt: 1 });
    if (account) {
      const transporter = await createTransporterForAccount(account);
      await transporter.sendMail({ from: formatFromHeader(account), ...mail });
      return { success: true, via: 'mailbox' };
    }
  } catch (e) {
    errors.push(e.message);
  }
  const r = await sendResendEmail(mail);
  if (r.success) return { success: true, via: 'platform' };
  errors.push(r.error);
  return { success: false, error: errors.filter(Boolean).join('; ') || 'No email sender available' };
}

export function loginUrlFor(origin) {
  const base = String(process.env.NEXT_PUBLIC_APP_URL || origin || '').replace(/\/+$/, '');
  return `${base}/login`;
}

/**
 * Connect with Facebook (WhatsApp Embedded Signup), Connect with Instagram (Business Login),
 * task notes, and the team-member invite email.
 * Run: node --test tests/meta-login-and-invites.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import fs from 'node:fs';

register(new URL('../scripts/test-alias-hooks.mjs', import.meta.url));

const ENV_KEYS = ['META_APP_ID', 'META_APP_SECRET', 'META_EMBEDDED_SIGNUP_CONFIG_ID', 'META_CONFIG_ID', 'FACEBOOK_APP_ID',
  'INSTAGRAM_APP_ID', 'INSTAGRAM_APP_SECRET', 'INSTAGRAM_REDIRECT_URI', 'META_GRAPH_VERSION', 'JWT_SECRET'];
const saved = {};

let P; let ES; let IG; let INV; let TU;
before(async () => {
  ENV_KEYS.forEach((k) => { saved[k] = process.env[k]; delete process.env[k]; });
  process.env.JWT_SECRET = 'test-secret-for-state';
  P = await import('../lib/meta/platformApps.js');
  ES = await import('../lib/whatsapp/embeddedSignup.js');
  IG = await import('../lib/instagram/oauth.js');
  INV = await import('../lib/team/inviteEmail.js');
  TU = await import('../app/automation/components/tasks/utils.js');
});
after(() => {
  ENV_KEYS.forEach((k) => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });
});

const reqWith = (headers) => ({ headers: { get: (k) => headers[k.toLowerCase()] ?? null } });

describe('platform Meta app config (no hard-coded ids)', () => {
  it('WhatsApp embedded signup is off and lists what is missing when env is empty', () => {
    const c = P.publicWhatsappEmbeddedConfig();
    assert.equal(c.enabled, false);
    assert.deepEqual(c.missing, ['META_APP_ID', 'META_APP_SECRET', 'META_EMBEDDED_SIGNUP_CONFIG_ID']);
  });

  it('reads ids from env, never exposes the secret', () => {
    process.env.META_APP_ID = '111';
    process.env.META_APP_SECRET = 'shh';
    process.env.META_CONFIG_ID = '222';
    const c = P.publicWhatsappEmbeddedConfig();
    assert.equal(c.enabled, true);
    assert.equal(c.appId, '111');
    assert.equal(c.configId, '222');
    assert.ok(!JSON.stringify(c).includes('shh'));
    delete process.env.META_APP_ID; delete process.env.META_APP_SECRET; delete process.env.META_CONFIG_ID;
  });

  it('graph version falls back to v21.0 for junk values', () => {
    process.env.META_GRAPH_VERSION = 'latest';
    assert.equal(P.graphVersion(), 'v21.0');
    process.env.META_GRAPH_VERSION = 'v23.0';
    assert.equal(P.graphVersion(), 'v23.0');
    delete process.env.META_GRAPH_VERSION;
  });

  it('Instagram redirect URI follows the request host (apex mapped to www) unless pinned', () => {
    assert.equal(P.instagramRedirectUri(reqWith({ host: 'leadforgrow.com' })), 'https://www.leadforgrow.com/automation/settings/instagram/callback');
    assert.equal(P.instagramRedirectUri(reqWith({ host: 'localhost:3000' })), 'http://localhost:3000/automation/settings/instagram/callback');
    process.env.INSTAGRAM_REDIRECT_URI = 'https://x.example/cb';
    assert.equal(P.instagramRedirectUri(reqWith({ host: 'leadforgrow.com' })), 'https://x.example/cb');
    delete process.env.INSTAGRAM_REDIRECT_URI;
  });
});

describe('WhatsApp embedded signup', () => {
  it('validates the finish body', () => {
    assert.throws(() => ES.parseFinishBody({}), /signup code/);
    assert.throws(() => ES.parseFinishBody({ code: 'abcdef', wabaId: 'x' }), /WhatsApp Business Account/);
    const ok = ES.parseFinishBody({ code: 'abcdef', waba_id: '123456', phone_number_id: '987654', coexistence: true });
    assert.deepEqual(ok, { code: 'abcdef', wabaId: '123456', phoneNumberId: '987654', coexistence: true });
    assert.equal(ES.parseFinishBody({ code: 'abcdef', wabaId: '123456', coexistence: 'yes' }).coexistence, false);
  });

  it('PIN is exactly 6 digits; verify tokens are unique', () => {
    for (let i = 0; i < 50; i++) assert.match(ES.newTwoStepPin(), /^\d{6}$/);
    assert.notEqual(ES.newWhatsAppVerifyToken(), ES.newWhatsAppVerifyToken());
  });

  it('refuses to exchange a code when the server is not configured', async () => {
    await assert.rejects(() => ES.exchangeCode('abcdef'), /not set up on this server/);
  });

  it('exchanges the code with the env app id + secret', async () => {
    const realFetch = globalThis.fetch;
    let called;
    globalThis.fetch = async (url) => { called = String(url); return new Response(JSON.stringify({ access_token: 'TOK' }), { status: 200 }); };
    try {
      const token = await ES.exchangeCode('thecode', { enabled: true, appId: 'A1', appSecret: 'S1', graphVersion: 'v21.0', missing: [] });
      assert.equal(token, 'TOK');
      assert.match(called, /graph\.facebook\.com\/v21\.0\/oauth\/access_token/);
      assert.match(called, /client_id=A1/);
      assert.match(called, /code=thecode/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('Instagram Business Login', () => {
  it('authorize URL carries app id, redirect, scopes and state', () => {
    const url = new URL(IG.buildAuthorizeUrl({ appId: 'IGAPP', redirectUri: 'https://a.b/cb', state: 'S' }));
    assert.equal(url.origin + url.pathname, 'https://www.instagram.com/oauth/authorize');
    assert.equal(url.searchParams.get('client_id'), 'IGAPP');
    assert.equal(url.searchParams.get('redirect_uri'), 'https://a.b/cb');
    assert.equal(url.searchParams.get('response_type'), 'code');
    assert.ok(url.searchParams.get('scope').includes('instagram_business_manage_messages'));
    assert.equal(url.searchParams.get('state'), 'S');
  });

  it('state is tied to the workspace and user that started the login', () => {
    const state = IG.makeState('biz1', 'user1');
    assert.doesNotThrow(() => IG.readState(state, 'biz1', 'user1'));
    assert.throws(() => IG.readState(state, 'biz2', 'user1'), /different workspace/);
    assert.throws(() => IG.readState(state, 'biz1', 'user2'), /different workspace/);
    assert.throws(() => IG.readState('garbage', 'biz1', 'user1'), /expired/);
  });

  it('does not finish when the server is not configured', async () => {
    await assert.rejects(() => IG.completeInstagramOAuth({ businessId: 'b', userId: 'u', code: 'c', state: 's', redirectUri: 'r' }), /not set up on this server/);
  });
});

describe('Tasks page notes', () => {
  it('shows the task note first, then lead notes newest first', () => {
    const r = TU.taskNotesPreview({
      notes: 'Call after 5pm',
      updatedAt: '2026-12-05T10:00:00Z',
      leadId: { notes: [
        { text: 'old note', addedAt: '2026-11-01T00:00:00Z' },
        { text: 'newer   note', addedAt: '2026-12-01T00:00:00Z' },
        { text: '   ' },
      ] },
    });
    assert.equal(r.latest, 'Call after 5pm');
    assert.equal(r.count, 3);
    assert.ok(r.full.indexOf('newer note') < r.full.indexOf('old note'));
    assert.match(r.full, /^Task/);
  });

  it('falls back to the newest lead note, and is empty without notes', () => {
    assert.equal(TU.taskNotesPreview({ leadId: { notes: [{ text: 'A', addedAt: '2026-01-01' }, { text: 'B', addedAt: '2026-02-01' }] } }).latest, 'B');
    assert.deepEqual(TU.taskNotesPreview({ leadId: null }), { latest: '', full: '', count: 0 });
  });

  it('table has a Notes column and the API returns lead notes', () => {
    const cols = fs.readFileSync(new URL('../app/automation/components/tasks/constants.js', import.meta.url), 'utf8');
    assert.match(cols, /key: 'notes', label: 'Notes'/);
    const route = fs.readFileSync(new URL('../app/api/automation/tasks/route.js', import.meta.url), 'utf8');
    assert.match(route, /populate\('leadId', 'name phone serviceInterest notes'\)/);
    assert.match(route, /notes: typeof notes === 'string'/);
  });
});

describe('Team member invite email', () => {
  it('generated passwords pass the policy and differ', async () => {
    const { evaluatePassword } = await import('../lib/security/passwordPolicy.js');
    const a = INV.generateTempPassword('new@x.com');
    const b = INV.generateTempPassword('new@x.com');
    assert.notEqual(a, b);
    assert.equal(evaluatePassword(a, { email: 'new@x.com' }).ok, true);
  });

  it('email carries the login details and escapes names', () => {
    const m = INV.buildInviteEmail({
      businessName: 'Acme <b>', inviterName: 'Riya', firstName: 'Sam', email: 'sam@acme.com',
      password: 'Pw!12345abcdEF', loginUrl: 'https://www.leadforgrow.com/login', roleLabel: 'Manager',
    });
    assert.match(m.subject, /Acme <b>/);
    assert.ok(m.html.includes('Acme &lt;b&gt;'));
    assert.ok(!m.html.includes('Acme <b>'));
    assert.ok(m.html.includes('Pw!12345abcdEF'));
    assert.ok(m.text.includes('sam@acme.com'));
    assert.ok(m.text.includes('https://www.leadforgrow.com/login'));
    assert.match(m.text, /choose your own password/);
  });

  it('an existing account gets no password in the email', () => {
    const m = INV.buildInviteEmail({ businessName: 'Acme', email: 'old@acme.com', password: null, loginUrl: 'u' });
    assert.ok(!/Temporary password/.test(m.html));
    assert.match(m.text, /existing LeadForGrow account/);
  });

  it('team route forces a password change and emails the member', () => {
    const route = fs.readFileSync(new URL('../app/api/automation/team/route.js', import.meta.url), 'utf8');
    assert.match(route, /mustRotatePassword: true/);
    assert.match(route, /sendWorkspaceEmail\(business/);
    assert.ok(!route.includes('Math.random().toString(36)'));
  });
});

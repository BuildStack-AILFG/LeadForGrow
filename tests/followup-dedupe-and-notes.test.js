/**
 * One automatic follow-up task per lead (CRM "First follow-up" + "Follow-up Reminder" rule
 * used to both create one), and the Leads table Notes column.
 * Run: node --test tests/followup-dedupe-and-notes.test.js
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

register(new URL('../scripts/test-alias-hooks.mjs', import.meta.url));

let G, C, U;
before(async () => {
  G = await import('../lib/crm/followUpTaskGuard.js');
  C = await import('../app/automation/components/leads/constants.js');
  U = await import('../app/automation/components/leads/utils.js');
});

const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

describe('follow-up task dedupe', () => {
  it('the guard matches both automatic follow-up titles, not other tasks', () => {
    assert.ok(G.FOLLOW_UP_TASK_TITLE.test('First follow-up: Priya'));
    assert.ok(G.FOLLOW_UP_TASK_TITLE.test('Follow up: Priya'));
    assert.ok(!G.FOLLOW_UP_TASK_TITLE.test('Automated follow-up email: Priya'));
    assert.ok(!G.FOLLOW_UP_TASK_TITLE.test('1h before meeting'));
  });
  it('both creators check the shared guard', () => {
    assert.match(src('lib/automationEngine.js'), /findOpenFollowUpTask\(business\._id, lead\._id\)/);
    assert.match(src('lib/crm/pipelineAutomation.js'), /findOpenFollowUpTask\(business\._id, lead\._id\)/);
  });
});

describe('Leads Notes column', () => {
  it('replaces Last activity', () => {
    const keys = C.TABLE_COLUMNS.map((c) => c.key);
    assert.ok(keys.includes('notes'));
    assert.ok(!keys.includes('lastActivity'));
  });
  it('shows the newest note on one line and every note in the tooltip', () => {
    const r = U.leadNotesPreview([
      { text: 'old note', addedAt: '2026-12-01T10:00:00Z' },
      { text: 'new\n  note', addedAt: '2026-12-04T10:00:00Z' },
      { text: '   ' },
    ]);
    assert.equal(r.latest, 'new note');
    assert.ok(r.full.indexOf('new') < r.full.indexOf('old note'));
    assert.ok(r.full.includes('old note'));
  });
  it('handles no notes', () => {
    assert.deepEqual(U.leadNotesPreview(undefined), { latest: '', full: '' });
  });
});

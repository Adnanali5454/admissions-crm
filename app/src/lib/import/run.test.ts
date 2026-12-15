import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plan, type MigrationOptions } from './run';

const opts = (over: Partial<MigrationOptions> = {}): MigrationOptions => ({
  fileName: 'feed.csv',
  mapping: { first_name: '0', last_name: '1', email: '2', phone: '3' },
  dedupeOn: 'phone', onDuplicate: 'skip',
  journeyId: null, stageId: null, channelGroupId: null, campaign: null,
  assignMode: 'none', assignTo: null, dryRun: true,
  ...over,
});

const HEAD = 'first_name,last_name,email,phone';
const none = () => null;

/* ── rejections, each of which names the row and the reason ─────────────── */

test('a row with no name is rejected rather than imported nameless', () => {
  const p = plan(`${HEAD}\n,Rao,a@b.co,+919000000001`, opts(), none);
  assert.equal(p.rows[0].action, 'error');
  assert.match(p.rows[0].reason!, /No name/);
});

test('a row with no phone and no email is rejected', () => {
  const p = plan(`${HEAD}\nAsha,Rao,,`, opts(), none);
  assert.match(p.rows[0].reason!, /No way to reach/);
});

test('a malformed email is rejected with the value quoted back', () => {
  const p = plan(`${HEAD}\nAsha,Rao,not-an-email,`, opts(), none);
  assert.match(p.rows[0].reason!, /not-an-email/);
});

test('a phone too short to dial is rejected', () => {
  const p = plan(`${HEAD}\nAsha,Rao,,123`, opts(), none);
  assert.match(p.rows[0].reason!, /too short/);
});

test('a ragged row is rejected with both column counts', () => {
  const p = plan(`${HEAD}\nAsha,Rao,a@b.co`, opts(), none);
  assert.match(p.rows[0].reason!, /3 columns; the header has 4/);
});

test('a valid row is planned as a create', () => {
  const p = plan(`${HEAD}\nAsha,Rao,a@b.co,+919000000001`, opts(), none);
  assert.equal(p.rows[0].action, 'create');
  assert.equal(p.rows[0].values.first_name, 'Asha');
});

/* ── duplicates inside the file, which a database check alone misses ────── */

test('the same person twice in one file is caught, naming the earlier line', () => {
  const p = plan(
    `${HEAD}\nAsha,Rao,a@b.co,+919000000001\nAsha,Rao,a@b.co,+919000000001`,
    opts(), none);
  assert.equal(p.rows[0].action, 'create');
  assert.equal(p.rows[1].action, 'error');
  assert.match(p.rows[1].reason!, /already on line 2/);
});

test('the same number formatted differently is still the same person', () => {
  const p = plan(
    `${HEAD}\nAsha,Rao,,+91 90000 00001\nAsha,Rao,,09000000001`,
    opts(), none);
  assert.equal(p.rows[1].action, 'error');
});

test('matching on email catches a duplicate the phone rule would miss', () => {
  const p = plan(
    `${HEAD}\nAsha,Rao,a@b.co,+919000000001\nA,R,A@B.CO,+919000000002`,
    opts({ dedupeOn: 'email' }), none);
  assert.equal(p.rows[1].action, 'error');
});

test('with dedupe off, two identical rows both import', () => {
  const p = plan(
    `${HEAD}\nAsha,Rao,a@b.co,+919000000001\nAsha,Rao,a@b.co,+919000000001`,
    opts({ dedupeOn: 'none' }), none);
  assert.deepEqual(p.rows.map((r) => r.action), ['create', 'create']);
});

/* ── duplicates already in the CRM ──────────────────────────────────────── */

test('an existing lead is skipped by default, and says so', () => {
  const p = plan(`${HEAD}\nAsha,Rao,a@b.co,+919000000001`, opts(), () => 'lead-1');
  assert.equal(p.rows[0].action, 'skip');
  assert.equal(p.rows[0].existingId, 'lead-1');
});

test('on update, the row is planned as an update against that lead', () => {
  const p = plan(`${HEAD}\nAsha,Rao,a@b.co,+919000000001`,
    opts({ onDuplicate: 'update' }), () => 'lead-1');
  assert.equal(p.rows[0].action, 'update');
});

test('on re-enquiry, the row is planned as a re-enquiry', () => {
  const p = plan(`${HEAD}\nAsha,Rao,a@b.co,+919000000001`,
    opts({ onDuplicate: 'reenquiry' }), () => 'lead-1');
  assert.equal(p.rows[0].action, 'reenquiry');
});

test('with dedupe off, the CRM is not consulted at all', () => {
  let asked = 0;
  plan(`${HEAD}\nAsha,Rao,a@b.co,+919000000001`,
    opts({ dedupeOn: 'none' }), () => { asked++; return 'lead-1'; });
  assert.equal(asked, 0);
});

/* ── mapping ────────────────────────────────────────────────────────────── */

test('columns are read through the mapping, not by position', () => {
  const p = plan('phone,name\n+919000000001,Asha',
    opts({ mapping: { first_name: '1', phone: '0' } }), none);
  assert.equal(p.rows[0].values.first_name, 'Asha');
  assert.equal(p.rows[0].values.phone, '+919000000001');
});

test('an unmapped target simply comes through empty', () => {
  const p = plan('name,phone\nAsha,+919000000001',
    opts({ mapping: { first_name: '0', phone: '1' } }), none);
  assert.equal(p.rows[0].values.last_name, '');
});

test('a custom field column lands under its field id', () => {
  const p = plan('name,phone,profession\nAsha,+919000000001,Student',
    opts({ mapping: { first_name: '0', phone: '1', 'field:f-1': '2' } }), none,
    new Set(['f-1']));
  assert.equal(p.rows[0].custom['f-1'], 'Student');
});

test('a custom field that no longer exists is dropped rather than written', () => {
  // A saved preset outlives the field it maps to. Writing into a retired field id
  // would put data somewhere nothing reads it and nobody can find it.
  const p = plan('name,phone,old\nAsha,+919000000001,x',
    opts({ mapping: { first_name: '0', phone: '1', 'field:gone': '2' } }), none,
    new Set(['f-1']));
  assert.deepEqual(p.rows[0].custom, {});
});

test('a quoted name containing a comma maps correctly rather than shifting columns', () => {
  const p = plan(`${HEAD}\n"Sharma, Asha",Rao,a@b.co,+919000000001`, opts(), none);
  assert.equal(p.rows[0].action, 'create');
  assert.equal(p.rows[0].values.first_name, 'Sharma, Asha');
  assert.equal(p.rows[0].values.phone, '+919000000001');
});

/* ── the counts an operator reads before committing ─────────────────────── */

test('the plan counts every outcome, and they add up', () => {
  const rows = [
    'Asha,Rao,a@b.co,+919000000001',     // create
    ',Rao,b@b.co,+919000000002',          // error: no name
    'Bilal,Khan,c@b.co,+919000000003',    // skip (existing)
    'Asha,Rao,a@b.co,+919000000001',      // error: duplicate in file
  ].join('\n');
  const p = plan(`${HEAD}\n${rows}`, opts(),
    (phone) => (phone.includes('0000003') ? 'lead-x' : null));
  assert.deepEqual(p.counts, { total: 4, create: 1, update: 0, reenquiry: 0, skip: 1, error: 2 });
  assert.equal(p.counts.create + p.counts.update + p.counts.reenquiry + p.counts.skip + p.counts.error,
    p.counts.total);
});

test('every planned row keeps its original cells for the error file', () => {
  const p = plan(`${HEAD}\n,Rao,a@b.co,+919000000001`, opts(), none);
  assert.deepEqual(p.rows[0].cells, ['', 'Rao', 'a@b.co', '+919000000001']);
});

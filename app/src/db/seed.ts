/**
 * Seeds a fresh database with the tenant's real operating configuration,
 * captured during the teardown and corrected per the findings register.
 *
 *   npm run db:push && npm run db:seed
 */
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db, pool } from './client';
import * as s from './schema';
import {
  JOURNEYS, LEAD_STAGES, EXTRA_STAGES, FIELD_GROUPS, FIELDS,
  CHANNELS, SOURCES, MEDIUMS, TAXONOMY, SCORING_RULES,
  PERMISSIONS, ROLES, ROLE_PERMISSIONS,
} from './reference-data';

const slugify = (v: string) =>
  v.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48);

async function main() {
  console.log('seeding…');

  /* organization */
  const [org] = await db.insert(s.organizations).values({
    name: 'Demo Academy', slug: 'demo-academy', timezone: 'Asia/Kolkata', currency: 'INR',
  }).returning();
  console.log(`  organization ${org.name}`);

  /* permissions + roles */
  await db.insert(s.permissions).values(
    PERMISSIONS.map(([id, resource, action, description]) => ({ id, resource, action, description })),
  ).onConflictDoNothing();

  const roleIds = new Map<string, string>();
  for (const r of ROLES) {
    const [row] = await db.insert(s.roles).values({
      organizationId: org.id, name: r.name, userType: r.userType, isSystem: true,
    }).returning();
    roleIds.set(r.name, row.id);
    const perms = ROLE_PERMISSIONS[r.name] ?? [];
    if (perms.length) {
      await db.insert(s.rolePermissions).values(
        perms.map((p) => ({ roleId: row.id, permissionId: p, scope: r.scope })),
      ).onConflictDoNothing();
    }
  }
  console.log(`  ${ROLES.length} roles, ${PERMISSIONS.length} permissions`);

  /* journeys + stages */
  const journeyIds = new Map<string, string>();
  for (const j of JOURNEYS) {
    const [row] = await db.insert(s.journeys).values({ organizationId: org.id, ...j }).returning();
    journeyIds.set(j.key, row.id);
  }

  const leadJourneyId = journeyIds.get('lead')!;
  const allStages = [...LEAD_STAGES, ...EXTRA_STAGES];
  let stageCount = 0, subStageCount = 0;
  for (const [i, st] of allStages.entries()) {
    const [row] = await db.insert(s.stages).values({
      organizationId: org.id, journeyId: leadJourneyId,
      name: st.name, color: st.color, sortOrder: i,
      isDefault: st.isDefault ?? false,
      followUpRequired: st.followUpRequired ?? false,
      noteRequired: st.noteRequired ?? false,
      isDone: st.isDone ?? false,
      isEnrollment: st.isEnrollment ?? false,
      suppressesContact: st.suppressesContact ?? false,
      slaHours: st.slaHours ?? null,
    }).returning();
    stageCount++;
    if (st.subStages.length) {
      await db.insert(s.subStages).values(
        st.subStages.map((ss, k) => ({
          organizationId: org.id, stageId: row.id, name: ss.name, sortOrder: k,
          lossCategory: ss.lossCategory ?? null,
          suppressesContact: ss.suppressesContact ?? false,
        })),
      );
      subStageCount += st.subStages.length;
    }
  }
  console.log(`  ${stageCount} stages, ${subStageCount} sub-stages`);

  /* field groups + fields */
  const groupIds = new Map<string, string>();
  for (const [i, name] of FIELD_GROUPS.entries()) {
    const [row] = await db.insert(s.fieldGroups).values({
      organizationId: org.id, name, sortOrder: i,
    }).returning();
    groupIds.set(name, row.id);
  }
  for (const [i, f] of FIELDS.entries()) {
    const key = slugify(f.key);
    if (!/^[a-z][a-z0-9_]{0,47}$/.test(key)) throw new Error(`unsafe field key: ${f.key}`);
    await db.insert(s.fields).values({
      organizationId: org.id, key, label: f.label, type: f.type,
      groupId: groupIds.get(f.group) ?? null,
      contexts: f.contexts ?? ['crm'],
      isSystem: f.isSystem ?? false,
      validation: (f.validation ?? {}) as never,
      sortOrder: { crm: i, quick_add: f.contexts?.includes('quick_add') ? i : 999 },
      piiClass: f.piiClass ?? 'none',
      active: f.active ?? true,
    });
  }
  console.log(`  ${FIELD_GROUPS.length} field groups, ${FIELDS.length} fields`);

  /* attribution */
  const channelIds = new Map<string, string>();
  for (const name of CHANNELS) {
    const [row] = await db.insert(s.channels).values({
      organizationId: org.id, name, key: slugify(name),
    }).returning();
    channelIds.set(name, row.id);
  }
  const sourceIds = new Map<string, string>();
  for (const src of SOURCES) {
    const [row] = await db.insert(s.sources).values({
      organizationId: org.id, name: src.name, key: slugify(src.name), isPublisher: src.isPublisher,
    }).returning();
    sourceIds.set(src.name, row.id);
  }
  const mediumIds = new Map<string, string>();
  for (const name of MEDIUMS) {
    const [row] = await db.insert(s.mediums).values({
      organizationId: org.id, name, key: slugify(name),
    }).returning();
    mediumIds.set(name, row.id);
  }

  // A few valid combinations, with entry flags — attribution integrity from day one.
  const groups: [string, string, string[], boolean, boolean][] = [
    ['Organic', 'Website', ['Download brochure form', 'Inquiry Form', 'Enrollment form'], false, false],
    ['Offline', 'Add Lead Form', ['Walk-In', 'Reference'], true, false],
    ['Offline', 'Bulk Upload', ['Unknown'], false, true],
    ['Paid Ads', 'Meta', ['Paid Ads', 'Landing Page'], false, false],
    ['Paid Ads', 'Google', ['Paid Ads', 'Organic Search'], false, false],
    ['Referrals', 'Reference', ['Reference'], true, false],
    ['Online', 'IVR Incoming', ['IVR Direct'], false, false],
  ];
  for (const [ch, src, meds, manual, bulk] of groups) {
    await db.insert(s.channelGroups).values({
      organizationId: org.id,
      channelId: channelIds.get(ch)!,
      sourceId: sourceIds.get(src)!,
      mediumIds: meds.map((m) => mediumIds.get(m)!).filter(Boolean),
      allowManual: manual, allowBulkUpload: bulk,
    });
  }
  console.log(`  ${CHANNELS.length} channels, ${SOURCES.length} sources, ${MEDIUMS.length} mediums, ${groups.length} channel groups`);

  /* taxonomy */
  for (const lvl of TAXONOMY.levels) {
    await db.insert(s.taxonomyLevels).values({ organizationId: org.id, ...lvl });
  }
  let nodeCount = 0;
  for (const [i, parent] of TAXONOMY.nodes.entries()) {
    const [p] = await db.insert(s.taxonomyNodes).values({
      organizationId: org.id, levelOrdinal: 1, name: parent.name, code: parent.code, sortOrder: i,
    }).returning();
    nodeCount++;
    for (const [k, child] of parent.children.entries()) {
      await db.insert(s.taxonomyNodes).values({
        organizationId: org.id, levelOrdinal: 2, parentId: p.id,
        name: child.name, code: child.code, sortOrder: k,
      });
      nodeCount++;
    }
  }
  console.log(`  taxonomy: ${TAXONOMY.levels.length} levels, ${nodeCount} nodes`);

  /* scoring */
  await db.insert(s.scoringRules).values(
    SCORING_RULES.map((r) => ({ organizationId: org.id, ...r })),
  );
  console.log(`  ${SCORING_RULES.length} scoring rules (fit + engagement)`);

  /* a system user and an admin */
  const [sysUser] = await db.insert(s.users).values({
    email: 'system@localhost', firstName: 'System', lastName: 'User', isSystem: true,
  }).returning();
  await db.insert(s.memberships).values({
    userId: sysUser.id, organizationId: org.id, roleId: roleIds.get('Admin')!,
    state: 'active', isDefaultAssignee: true,
  });

  /* system saved views — what a counsellor should actually land on */
  const [adminMembership] = await db.select().from(s.memberships).where(eq(s.memberships.organizationId, org.id));
  await db.insert(s.savedViews).values([
    {
      organizationId: org.id, name: 'My overdue follow-ups', entity: 'lead', isSystem: true, isShared: true,
      conditions: { any: [{ all: [
        { key: 'counters.next_follow_up_at', op: 'is_overdue' },
      ] }] } as never,
      columns: ['reference', 'first_name', 'phone', 'stage', 'counters.next_follow_up_at', 'score.engagement'],
      sort: [{ key: 'counters.next_follow_up_at', dir: 'asc' }],
      ownerId: adminMembership?.id ?? null,
    },
    {
      organizationId: org.id, name: 'Over-contacted leads', entity: 'lead', isSystem: true, isShared: true,
      conditions: { any: [{ all: [
        { key: 'counters.contacts_last_24h', op: 'gt', value: 5 },
      ] }] } as never,
      columns: ['reference', 'first_name', 'phone', 'stage', 'counters.contacts_last_24h', 'counters.outgoing_unanswered'],
      sort: [{ key: 'counters.contacts_last_24h', dir: 'desc' }],
      ownerId: adminMembership?.id ?? null,
    },
    {
      organizationId: org.id, name: 'Chased but never reached', entity: 'lead', isSystem: true, isShared: true,
      conditions: { any: [{ all: [
        { key: 'counters.outgoing_unanswered', op: 'gte', value: 8 },
        { key: 'counters.incoming_answered', op: 'eq', value: 0 },
      ] }] } as never,
      columns: ['reference', 'first_name', 'phone', 'stage', 'counters.outgoing_unanswered'],
      sort: [{ key: 'counters.outgoing_unanswered', dir: 'desc' }],
      ownerId: adminMembership?.id ?? null,
    },
    {
      organizationId: org.id, name: 'Hot and unworked', entity: 'lead', isSystem: true, isShared: true,
      conditions: { any: [{ all: [
        { key: 'score.engagement', op: 'gte', value: 60 },
        { key: 'counters.last_contact_at', op: 'is_empty' },
      ] }] } as never,
      columns: ['reference', 'first_name', 'phone', 'stage', 'score.engagement', 'created_at'],
      sort: [{ key: 'score.engagement', dir: 'desc' }],
      ownerId: adminMembership?.id ?? null,
    },
  ]);
  console.log('  4 system saved views (none of these were expressible in the old rules engine)');

  /* printable documents — the two a student actually receives.
     Seeded because an empty Printable Templates screen makes the offer-letter
     download look like a missing feature rather than an unwritten letter. */
  await db.insert(s.printableTemplates).values([
    {
      organizationId: org.id,
      key: 'offer_letter', name: 'Offer of Admission', kind: 'offer_letter',
      description: 'The standard offer. Sent when an application reaches Offered.',
      header: '<h2 style="margin:0">{{org_name}}</h2><p style="margin:2px 0 0;font-size:10pt;color:#555">Admissions Office</p>',
      body: [
        '<h1>Offer of Admission</h1>',
        '<p>{{today}}</p>',
        '<p>Dear {{first_name}},</p>',
        '<p>Following your application <strong>{{reference}}</strong>, we are delighted to offer you a place on <strong>{{course}}</strong> at {{org_name}}.</p>',
        '<table><tbody>',
        '<tr><th>Programme</th><td>{{course}}</td></tr>',
        '<tr><th>Application reference</th><td>{{reference}}</td></tr>',
        '<tr><th>Fee</th><td>{{currency}} {{fee_amount}}</td></tr>',
        '<tr><th>Discount applied</th><td>{{currency}} {{fee_discount}}</td></tr>',
        '<tr><th>Payable to confirm your place</th><td><strong>{{currency}} {{fee_payable}}</strong></td></tr>',
        '</tbody></table>',
        '<p>Your counsellor, {{counsellor}}, will be in touch to help you complete the next steps. If anything here does not look right, reply to this letter before you pay.</p>',
        '<p>Warm regards,<br>Admissions Office<br>{{org_name}}</p>',
      ].join('\n'),
      footer: '<p>This offer is made on the information provided in your application. {{org_name}}</p>',
    },
    {
      organizationId: org.id,
      key: 'fee_receipt', name: 'Fee Receipt', kind: 'receipt',
      description: 'Issued against a settled payment.',
      header: '<h2 style="margin:0">{{org_name}}</h2><p style="margin:2px 0 0;font-size:10pt;color:#555">Fee Receipt</p>',
      body: [
        '<h1>Receipt</h1>',
        '<p>Received with thanks from <strong>{{full_name}}</strong> ({{reference}}).</p>',
        '<table><tbody>',
        '<tr><th>Towards</th><td>{{fee_component}}</td></tr>',
        '<tr><th>Amount</th><td>{{currency}} {{fee_amount}}</td></tr>',
        '<tr><th>Discount</th><td>{{currency}} {{fee_discount}}</td></tr>',
        '<tr><th>Paid</th><td><strong>{{currency}} {{fee_payable}}</strong></td></tr>',
        '<tr><th>Date</th><td>{{paid_on}}</td></tr>',
        '<tr><th>Transaction</th><td>{{receipt_number}}</td></tr>',
        '</tbody></table>',
        '<p>This receipt is issued electronically and is valid without a signature.</p>',
      ].join('\n'),
      footer: '<p>{{org_name}} · Issued {{today}}</p>',
    },
  ]);
  console.log('  2 printable templates (offer letter, fee receipt)');

  /* configuration values, referenced as {{vars.KEY}}.
     Seeded so the letters above resolve out of the box, and so the concept is
     discoverable — an empty Variables screen explains nothing. */
  await db.insert(s.automationVariables).values([
    { organizationId: org.id, key: 'SUPPORT_NUMBER', value: '+91 80 0000 0100',
      description: 'Printed on offer letters and quoted in messages.' },
    { organizationId: org.id, key: 'SUPPORT_EMAIL', value: 'admissions@example.com',
      description: 'Where a student replies when something looks wrong.' },
    { organizationId: org.id, key: 'CAMPUS_ADDRESS', value: 'Bengaluru, Karnataka',
      description: 'Used on printed documents.' },
  ]);
  console.log('  3 configuration variables');

  console.log('done.');
}

main()
  .then(() => pool.end())
  .catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });

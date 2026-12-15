/**
 * Demo data — synthetic leads and history so every screen has something real to render.
 *
 *   npm run db:seed && npm run db:seed:demo
 *
 * All names, numbers and addresses here are invented. Nothing from the live system
 * we tore down is reproduced anywhere in this repository.
 */
import { eq, and } from 'drizzle-orm';
import { db, pool } from './client';
import * as s from './schema';
import { recordActivity, refreshCounters } from '@/lib/activity/record';

const FIRST = ['Aarav', 'Diya', 'Kabir', 'Ishita', 'Rohan', 'Meera', 'Arjun', 'Sana', 'Vikram', 'Priya',
  'Neel', 'Tara', 'Omar', 'Riya', 'Dev', 'Anaya', 'Karan', 'Zoya', 'Yash', 'Nisha',
  'Farhan', 'Leela', 'Manav', 'Aditi', 'Rehan', 'Kavya', 'Siddh', 'Mira', 'Aryan', 'Juhi'];
const LAST = ['Sharma', 'Patel', 'Reddy', 'Nair', 'Iyer', 'Khan', 'Singh', 'Das', 'Bose', 'Menon',
  'Joshi', 'Rao', 'Gupta', 'Shetty', 'Kulkarni'];
const CITIES: [string, string, string][] = [
  ['Pune', 'MH', 'IN'], ['Mumbai', 'MH', 'IN'], ['Hyderabad', 'TS', 'IN'],
  ['Bengaluru', 'KA', 'IN'], ['Delhi', 'DL', 'IN'], ['Chennai', 'TN', 'IN'],
];

let seedCounter = 7;
function rnd(n: number) { seedCounter = (seedCounter * 1103515245 + 12345) % 2147483648; return seedCounter % n; }
const pick = <T>(a: T[]): T => a[rnd(a.length)];
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);

async function main() {
  const [org] = await db.select().from(s.organizations).limit(1);
  if (!org) throw new Error('Run `npm run db:seed` first.');
  const orgId = org.id;

  console.log('demo data…');

  /* ── people ─────────────────────────────────────────────────────── */
  const { hash } = await import('@node-rs/argon2');
  const password = await hash('demo1234');

  const staff: { email: string; first: string; last: string; role: string; paused?: boolean }[] = [
    { email: 'admin@demo.crm', first: 'Ada', last: 'Admin', role: 'Admin' },
    { email: 'manager@demo.crm', first: 'Maya', last: 'Manager', role: 'Manager' },
    { email: 'lead@demo.crm', first: 'Leo', last: 'Leader', role: 'Team Leader' },
    { email: 'counsellor@demo.crm', first: 'Cara', last: 'Counsellor', role: 'Counsellor' },
    { email: 'counsellor2@demo.crm', first: 'Sam', last: 'Sethi', role: 'Counsellor' },
    { email: 'counsellor3@demo.crm', first: 'Ravi', last: 'Kapoor', role: 'Counsellor', paused: true },
    { email: 'loans@demo.crm', first: 'Lena', last: 'Loan', role: 'Loan Team' },
  ];

  const roles = await db.select().from(s.roles).where(eq(s.roles.organizationId, orgId));
  const roleId = (n: string) => roles.find((r) => r.name === n)!.id;
  const members: Record<string, string> = {};
  let teamLeaderMembership: string | null = null;

  for (const p of staff) {
    const [u] = await db.insert(s.users).values({
      email: p.email, firstName: p.first, lastName: p.last, passwordHash: password,
      phone: `+9198${String(10000000 + rnd(89999999)).slice(0, 8)}`,
      emailVerifiedAt: new Date(),
    }).onConflictDoNothing().returning();
    const user = u ?? (await db.select().from(s.users).where(eq(s.users.email, p.email)).limit(1))[0];
    const [m] = await db.insert(s.memberships).values({
      userId: user.id, organizationId: orgId, roleId: roleId(p.role),
      state: 'active', assignmentState: p.paused ? 'paused' : 'active',
      lastActiveAt: daysAgo(rnd(5)),
    }).onConflictDoNothing().returning();
    const mem = m ?? (await db.select().from(s.memberships)
      .where(and(eq(s.memberships.userId, user.id), eq(s.memberships.organizationId, orgId))).limit(1))[0];
    members[p.email] = mem.id;
    if (p.role === 'Team Leader') teamLeaderMembership = mem.id;
  }
  // Counsellors report to the team leader, which is what gives "team" scope meaning.
  for (const e of ['counsellor@demo.crm', 'counsellor2@demo.crm', 'counsellor3@demo.crm']) {
    await db.update(s.memberships).set({ managerMembershipId: teamLeaderMembership })
      .where(eq(s.memberships.id, members[e]));
  }
  console.log(`  ${staff.length} users (password: demo1234)`);

  /* ── reference lookups ──────────────────────────────────────────── */
  const stages = await db.select().from(s.stages).where(eq(s.stages.organizationId, orgId));
  const subs = await db.select().from(s.subStages).where(eq(s.subStages.organizationId, orgId));
  const sources = await db.select().from(s.sources);
  const channels = await db.select().from(s.channels);
  const mediums = await db.select().from(s.mediums);
  const nodes = await db.select().from(s.taxonomyNodes).where(eq(s.taxonomyNodes.organizationId, orgId));
  const courses = nodes.filter((n) => n.levelOrdinal === 2);
  const fields = await db.select().from(s.fields).where(eq(s.fields.organizationId, orgId));
  const fieldByKey = new Map(fields.map((f) => [f.key, f]));

  const stageByName = (n: string) => stages.find((x) => x.name === n)!;
  const subsOf = (stageId: string) => subs.filter((x) => x.stageId === stageId);
  const counsellorPool = ['counsellor@demo.crm', 'counsellor2@demo.crm', 'lead@demo.crm'].map((e) => members[e]);

  /* ── templates ──────────────────────────────────────────────────── */
  await db.insert(s.templates).values([
    { organizationId: orgId, channel: 'email', key: 'welcome', name: 'Welcome',
      description: 'Sent on first contact', subject: 'Welcome to {{org_name}}',
      body: 'Hi {{first_name}},\n\nThanks for your interest in {{course}}. Your counsellor {{counsellor}} will call you shortly.',
      variables: [{ name: 'first_name', fieldKey: 'first_name' }, { name: 'course' }, { name: 'counsellor' }] as never,
      approvalStatus: 'approved' },
    { organizationId: orgId, channel: 'email', key: 'callback_confirm', name: 'Callback confirmed',
      subject: 'Your callback is scheduled', body: 'Hi {{first_name}}, we will call you at {{time}}.',
      variables: [{ name: 'first_name', fieldKey: 'first_name' }, { name: 'time' }] as never, approvalStatus: 'approved' },
    { organizationId: orgId, channel: 'whatsapp', key: 'fresh_lead', name: 'Fresh lead greeting',
      body: 'Hi {{first_name}}, thanks for enquiring about {{course}}. Reply YES for details.',
      variables: [{ name: 'first_name', fieldKey: 'first_name' }, { name: 'course' }] as never,
      buttons: [{ text: 'Yes', type: 'quick_reply' }, { text: 'Not now', type: 'quick_reply' }] as never,
      approvalStatus: 'approved', externalId: 'wa_fresh_lead_v1' },
    { organizationId: orgId, channel: 'whatsapp', key: 'not_connected', name: 'Could not reach you',
      body: 'Hi {{first_name}}, we tried reaching you. When is a good time?',
      variables: [{ name: 'first_name', fieldKey: 'first_name' }] as never, approvalStatus: 'approved' },
    { organizationId: orgId, channel: 'whatsapp', key: 'payment_link', name: 'Payment link',
      body: 'Hi {{first_name}}, here is your payment link: {{link}}',
      variables: [{ name: 'first_name' }, { name: 'link' }] as never, approvalStatus: 'pending' },
    { organizationId: orgId, channel: 'sms', key: 'otp', name: 'OTP', body: 'Your code is {{code}}. Valid 10 minutes.',
      variables: [{ name: 'code' }] as never, approvalStatus: 'approved', dltTemplateId: '1107xxxxxxxxxxxx' },

    /* The dunning ladder. Four rungs, escalating in tone and in channel. Every variable
       here resolves from the payment or the organization — nothing optional like a
       course preference or an owner, because a failed merge holds the rung rather than
       burning it, and a lead missing one of those would then never be chased at all. */
    { organizationId: orgId, channel: 'whatsapp', key: 'payment_due_soon', name: 'Fee due in two days',
      body: 'Hi {{full_name}}, a quick reminder that your {{component}} fee of {{amount}} is due on {{due_date}}. Reply here if anything needs sorting. — {{org_name}}',
      variables: [{ name: 'full_name' }, { name: 'component' }, { name: 'amount' },
        { name: 'due_date' }, { name: 'org_name' }] as never,
      approvalStatus: 'approved' },
    { organizationId: orgId, channel: 'whatsapp', key: 'payment_overdue', name: 'Fee overdue — day one',
      body: 'Hi {{full_name}}, your {{component}} fee of {{amount}} was due on {{due_date}} and we have not seen it yet. If you have already paid, please ignore this. If something is in the way, reply here and we will work it out. — {{org_name}}',
      variables: [{ name: 'full_name' }, { name: 'component' }, { name: 'amount' },
        { name: 'due_date' }, { name: 'org_name' }] as never,
      approvalStatus: 'approved' },
    { organizationId: orgId, channel: 'email', key: 'payment_overdue_email', name: 'Fee overdue — in writing',
      subject: 'Outstanding {{component}} fee — {{amount}}',
      body: 'Hi {{full_name}},\n\nOur records show an outstanding {{component}} fee of {{amount}}, which was due on {{due_date}}.\n\nIf the payment has already been made, please reply with the reference and we will reconcile it. If you would like to discuss an instalment plan, reply to this email and we will arrange one.\n\n{{org_name}}',
      variables: [{ name: 'full_name' }, { name: 'component' }, { name: 'amount' },
        { name: 'due_date' }, { name: 'org_name' }] as never,
      approvalStatus: 'approved' },
    { organizationId: orgId, channel: 'sms', key: 'payment_final_notice', name: 'Fee overdue — final notice',
      body: '{{org_name}}: your {{component}} fee of {{amount}}, due {{due_date}}, is now well overdue. Your seat cannot be held further without it. Please call us.',
      variables: [{ name: 'org_name' }, { name: 'component' }, { name: 'amount' }, { name: 'due_date' }] as never,
      approvalStatus: 'approved', dltTemplateId: '1107xxxxxxxxxxxx' },
  ]).onConflictDoNothing();
  console.log('  10 templates');

  /* ── one public enquiry form, ready to edit ─────────────────────── */
  // A form is a selection from the registry, so this seeds ids rather than a second
  // copy of the fields. It ships live: an empty Forms screen teaches nobody what the
  // feature is, and this one is a working example someone can rename and reuse.
  const professionField = fields.find((f) => f.key === 'profession');
  const timelineField = fields.find((f) => f.key === 'enrol_timeline');
  const firstGroup = (await db.select().from(s.channelGroups)
    .where(eq(s.channelGroups.organizationId, orgId)).limit(1))[0];
  await db.insert(s.publicForms).values({
    organizationId: orgId,
    slug: 'enquiry',
    name: 'Course enquiry — website',
    headline: 'Tell us about yourself',
    intro: 'Two minutes now, and a counsellor will call you with the batch dates, the fee structure '
      + 'and an honest answer about whether this course fits what you want.',
    submitLabel: 'Request a callback',
    fields: [
      { fieldId: 'first_name', required: true },
      { fieldId: 'last_name', required: false },
      { fieldId: 'phone', required: true },
      { fieldId: 'email', required: false },
      ...(professionField ? [{ fieldId: professionField.id, required: false }] : []),
      ...(timelineField ? [{ fieldId: timelineField.id, required: false }] : []),
    ],
    channelGroupId: firstGroup?.id ?? null,
    campaign: 'website-organic',
    journeyId: (await db.select().from(s.journeys)
      .where(and(eq(s.journeys.organizationId, orgId), eq(s.journeys.key, 'lead'))).limit(1))[0]?.id ?? null,
    taxonomyLevelOrdinal: 1,
    consentText: 'I agree to be contacted about this enquiry by phone, WhatsApp or email.',
    successHeadline: 'Thank you — we have your details.',
    successBody: 'A counsellor will call you within one working day.',
  }).onConflictDoNothing();
  console.log('  1 public form at /f/enquiry');

  /* ── fees and adjustments ───────────────────────────────────────── */
  const flagship = courses.filter((c) => ['PGD-UIUX', 'ADV-UIUX', 'UIUX-ACP'].includes(c.code ?? ''));
  for (const c of flagship) {
    await db.insert(s.feeSchedules).values([
      { organizationId: orgId, taxonomyNodeId: c.id, component: 'application', amount: '1500.00' },
      { organizationId: orgId, taxonomyNodeId: c.id, component: 'registration', amount: '10000.00' },
      { organizationId: orgId, taxonomyNodeId: c.id, component: 'course', amount: '75000.00',
        variesByFieldIds: [fieldByKey.get('profession')!.id] as never,
        variants: [{ match: { profession: 'student' }, amount: '65000.00' }] as never },
    ]);
  }
  await db.insert(s.feeAdjustments).values([
    { organizationId: orgId, kind: 'coupon', code: 'EARLY10', name: 'Early bird 10%', basis: 'percent',
      value: '10.00', maxCap: '8000.00', appliesToNodeIds: flagship.map((c) => c.id) as never,
      validFrom: daysAgo(30), validTo: daysAgo(-30), usageLimitTotal: 100 },
    { organizationId: orgId, kind: 'coupon', code: 'ALUMNI15', name: 'Alumni referral 15%', basis: 'percent',
      value: '15.00', appliesToNodeIds: flagship.map((c) => c.id) as never, usageLimitPerLead: 1 },
    { organizationId: orgId, kind: 'scholarship', name: 'Merit scholarship', basis: 'fixed',
      value: '20000.00', requiresApproval: true, appliesToNodeIds: flagship.map((c) => c.id) as never },
    { organizationId: orgId, kind: 'scholarship', name: 'Need-based support', basis: 'percent',
      value: '25.00', maxCap: '20000.00', requiresApproval: true },
  ]);
  console.log(`  ${flagship.length * 3} fee schedules, 4 adjustments`);

  /* ── automations ────────────────────────────────────────────────── */
  const fresh = stageByName('Fresh Lead');
  const callback = stageByName('Requested Callback');
  const notConnected = stageByName('Not Connected');
  const [waTemplate] = await db.select().from(s.templates)
    .where(and(eq(s.templates.organizationId, orgId), eq(s.templates.key, 'fresh_lead'))).limit(1);

  await db.insert(s.automations).values([
    {
      organizationId: orgId, name: 'Route new leads (round robin)',
      description: 'Every new lead goes to the next available counsellor.',
      trigger: 'lead_created', triggerConfig: {} as never, conditions: null,
      actions: [{ id: 'a1', type: 'assign_round_robin', config: { pool: counsellorPool } }] as never,
      priority: 10, isRouting: true, active: true,
    },
    {
      organizationId: orgId, name: 'Greet high-intent leads on WhatsApp',
      description: 'Only for leads with an engagement score above 20 — not a blanket blast.',
      trigger: 'lead_created', triggerConfig: {} as never,
      conditions: { any: [{ all: [{ key: 'score.engagement', op: 'gt', value: 20 }] }] } as never,
      actions: [{ id: 'a1', type: 'send_whatsapp', config: { templateId: waTemplate?.id } }] as never,
      priority: 50, isRouting: false, active: true,
    },
    {
      organizationId: orgId, name: 'Chased five times, never answered → flag for review',
      description: 'The rule the previous engine could not express: it only supported "equals".',
      trigger: 'lead_updated', triggerConfig: {} as never,
      conditions: { any: [{ all: [
        { key: 'counters.outgoing_unanswered', op: 'gte', value: 5 },
        { key: 'counters.incoming_answered', op: 'eq', value: 0 },
      ] }] } as never,
      actions: [
        { id: 'a1', type: 'create_task', config: { title: 'Verify contact details — never reached', dueInHours: 24 } },
        { id: 'a2', type: 'notify_user', config: { membershipId: teamLeaderMembership, message: 'Lead chased 5+ times with no answer' } },
      ] as never,
      priority: 60, isRouting: false, active: true,
    },
    {
      organizationId: orgId, name: 'Callback requested → schedule follow-up',
      trigger: 'stage_changed', triggerConfig: { toStage: callback.id } as never, conditions: null,
      actions: [
        { id: 'a1', type: 'create_followup', config: { dueInHours: 4, message: 'Callback requested' } },
        { id: 'a2', type: 'send_email', config: { templateId: null } },
      ] as never,
      priority: 40, isRouting: false, active: true,
    },
    {
      organizationId: orgId, name: 'SLA breach → escalate to team leader',
      trigger: 'sla_breached', triggerConfig: {} as never, conditions: null,
      actions: [{ id: 'a1', type: 'notify_user', config: { membershipId: teamLeaderMembership, message: 'Stage SLA breached' } }] as never,
      priority: 20, isRouting: false, active: true,
    },
    {
      organizationId: orgId, name: 'Push converted leads to Meta (conversion feedback)',
      description: 'Closes the loop between CRM outcome and ad spend.',
      trigger: 'stage_changed', triggerConfig: { toStage: stageByName('Converted').id } as never, conditions: null,
      actions: [{ id: 'a1', type: 'meta_capi', config: { eventName: 'Purchase' } }] as never,
      priority: 70, isRouting: false, active: false,
    },
  ]);
  console.log('  6 automations');

  /* ── leads ──────────────────────────────────────────────────────── */
  const distribution: [string, number][] = [
    ['Fresh Lead', 14], ['Requested Callback', 9], ['Opportunities', 7], ['Not Connected', 8],
    ['Future Prospect', 5], ['Payment', 4], ['Converted', 6], ['Onboarded', 3],
    ['Negative', 22], ['Lost After Registration', 2], ['Re-Inquiry', 3], ['Ad-Hoc', 2],
  ];

  let made = 0;
  const createdLeads: { id: string; stage: string }[] = [];

  for (const [stageName, count] of distribution) {
    const stage = stageByName(stageName);
    const stageSubs = subsOf(stage.id);
    for (let i = 0; i < count; i++) {
      made++;
      const first = pick(FIRST);
      const last = pick(LAST);
      const [city, st, cc] = pick(CITIES);
      const source = pick(sources.filter((x) => x.organizationId === orgId));
      const created = daysAgo(rnd(120) + 1);
      const sub = stageSubs.length ? pick(stageSubs) : null;
      const assignee = pick(counsellorPool);
      const course = pick(courses);

      const [lead] = await db.insert(s.leads).values({
        organizationId: orgId,
        reference: `L-${String(1000 + made)}`,
        journeyId: (await db.select().from(s.journeys)
          .where(and(eq(s.journeys.organizationId, orgId), eq(s.journeys.key, 'lead'))).limit(1))[0].id,
        stageId: stage.id, subStageId: sub?.id ?? null, stageEnteredAt: daysAgo(rnd(20)),
        assigneeId: assignee,
        firstName: first, lastName: last,
        email: `${first.toLowerCase()}.${last.toLowerCase()}${made}@example.com`,
        phone: `+9197${String(10000000 + rnd(89999999)).slice(0, 8)}`,
        emailVerified: rnd(3) > 0, phoneVerified: rnd(2) > 0,
        countryCode: cc, stateCode: st,
        primarySourceId: source.id,
        primaryChannelId: pick(channels.filter((c) => c.organizationId === orgId)).id,
        primaryMediumId: pick(mediums.filter((m) => m.organizationId === orgId)).id,
        primaryCampaign: pick(['Diwali-2026', 'AlwaysOn-Search', 'Webinar-Sept', 'Referral']),
        isReenquiry: stageName === 'Re-Inquiry',
        contactSuppressedAt: sub?.suppressesContact ? daysAgo(rnd(10)) : null,
        createdAt: created, updatedAt: daysAgo(rnd(10)),
        data: {
          [fieldByKey.get('profession')!.id]: pick(['student', 'working', 'freelancer']),
          [fieldByKey.get('institute_name')!.id]: pick(['Pune University', 'IIT Bombay', 'Symbiosis', 'Amity']),
          [fieldByKey.get('current_ctc')!.id]: String(300000 + rnd(12) * 100000),
          [fieldByKey.get('enrol_timeline')!.id]: pick(['immediately', 'within_month', 'one_to_three', 'later']),
        } as never,
      }).returning();
      createdLeads.push({ id: lead.id, stage: stageName });

      await db.insert(s.leadSources).values({
        organizationId: orgId, leadId: lead.id, rank: 1,
        channelId: lead.primaryChannelId, sourceId: source.id, mediumId: lead.primaryMediumId,
        campaign: lead.primaryCampaign, taxonomyNodeId: course.id,
        capturedById: assignee, enquiredAt: created,
      });
      await db.insert(s.leadPreferences).values({
        organizationId: orgId, leadId: lead.id, rank: 1, taxonomyNodeId: course.id,
      });

      // Activity history proportional to how far the lead travelled.
      const calls = stageName === 'Negative' ? 4 + rnd(8)
        : stageName === 'Not Connected' ? 3 + rnd(6)
        : stageName === 'Fresh Lead' ? rnd(2) : 2 + rnd(5);
      for (let k = 0; k < calls; k++) {
        const outgoing = rnd(4) > 0;
        const answered = rnd(3) === 0;
        await recordActivity({
          organizationId: orgId, leadId: lead.id, type: 'call', actorId: assignee,
          direction: outgoing ? 'outgoing' : 'incoming',
          callStatus: answered ? 'answered' : outgoing ? 'unanswered' : 'missed',
          durationSeconds: answered ? 30 + rnd(240) : 0,
          phoneUsed: lead.phone, phoneSlot: 'primary',
          occurredAt: daysAgo(rnd(40)),
        });
      }
      if (rnd(2) === 0) {
        await recordActivity({
          organizationId: orgId, leadId: lead.id, type: 'note_added', actorId: assignee,
          body: pick([
            'Wants weekend batch. Budget is the main question.',
            'Asked for the placement record before committing.',
            'Parents need to approve the fee. Calling back Friday.',
            'Comparing us against two other institutes.',
            'Number rang out three times. Trying the alternate next.',
          ]),
          occurredAt: daysAgo(rnd(30)),
        });
      }
      if (rnd(3) === 0) {
        await recordActivity({ organizationId: orgId, leadId: lead.id, type: 'whatsapp',
          actorId: assignee, body: 'Template: fresh_lead', occurredAt: daysAgo(rnd(20)) });
      }

      // Open work for the active stages.
      if (['Requested Callback', 'Opportunities', 'Future Prospect', 'Not Connected'].includes(stageName)) {
        const overdue = rnd(3) === 0;
        await db.insert(s.followups).values({
          organizationId: orgId, leadId: lead.id, assigneeId: assignee,
          dueAt: overdue ? daysAgo(rnd(5) + 1) : daysAgo(-(rnd(7) + 1)),
          message: 'Follow up on course details', status: 'pending',
        });
      }
      if (rnd(5) === 0) {
        await db.insert(s.tasks).values({
          organizationId: orgId, leadId: lead.id, assigneeId: assignee,
          title: pick(['Send brochure', 'Share placement report', 'Verify documents', 'Arrange a campus call']),
          dueAt: daysAgo(-(rnd(5) + 1)), status: 'open',
        });
      }
      if (rnd(6) === 0) {
        await db.insert(s.queries).values({
          organizationId: orgId, leadId: lead.id, category: pick(['Fees', 'Schedule', 'Placement', 'Documents']),
          subject: pick(['Is there an EMI option?', 'Can I switch batches?', 'What is the placement rate?']),
          status: pick(['open', 'ongoing', 'closed']), assigneeId: assignee,
          createdAt: daysAgo(rnd(20)),
        });
      }

      // Applications and payments for leads that got far enough.
      if (['Payment', 'Converted', 'Onboarded', 'Lost After Registration'].includes(stageName)) {
        const [app] = await db.insert(s.applications).values({
          organizationId: orgId, leadId: lead.id,
          reference: `APP-2026-${String(1000 + made)}`,
          formName: 'Documentation', taxonomyNodeId: course.id,
          status: stageName === 'Onboarded' ? 'accepted' : stageName === 'Converted' ? 'offered' : 'submitted',
          currentStepKey: 'documents', currentStepTitle: pick(['Documents', 'Education details', 'Review']),
          stepEnteredAt: daysAgo(rnd(15)), isSelected: true,
          offerLetterAt: ['Converted', 'Onboarded'].includes(stageName) ? daysAgo(rnd(10) + 3) : null,
          offerAcceptedAt: stageName === 'Onboarded' ? daysAgo(rnd(3)) : null,
          offerExpiresAt: daysAgo(-(rnd(20) + 5)),
        }).returning();

        await db.insert(s.payments).values({
          organizationId: orgId, leadId: lead.id, applicationId: app.id,
          component: 'application', amount: '1500.00',
          status: 'paid', provider: 'demo', providerRef: `pay_${made}a`,
          paidAt: daysAgo(rnd(20) + 5),
        });
        if (['Converted', 'Onboarded'].includes(stageName)) {
          await db.insert(s.payments).values({
            organizationId: orgId, leadId: lead.id, applicationId: app.id,
            component: 'registration', amount: '10000.00',
            status: stageName === 'Onboarded' ? 'paid' : 'pending',
            provider: 'demo', providerRef: `pay_${made}r`,
            linkUrl: `https://pay.example.com/${made}`,
            dueAt: daysAgo(-(rnd(10) + 1)),
            paidAt: stageName === 'Onboarded' ? daysAgo(rnd(5)) : null,
          });
        }
        if (stageName === 'Onboarded') {
          for (let inst = 1; inst <= 3; inst++) {
            await db.insert(s.payments).values({
              organizationId: orgId, leadId: lead.id, applicationId: app.id,
              component: 'installment', amount: '21666.67',
              status: inst === 1 ? 'paid' : 'pending', provider: 'demo',
              dueAt: daysAgo(-(inst * 30)), paidAt: inst === 1 ? daysAgo(2) : null,
            });
          }
        }
      }

      await refreshCounters(lead.id, orgId);
    }
  }
  console.log(`  ${made} leads with activity, follow-ups, tasks, queries, applications and payments`);

  /* ── a few raw-journey leads ────────────────────────────────────── */
  const [rawJourney] = await db.select().from(s.journeys)
    .where(and(eq(s.journeys.organizationId, orgId), eq(s.journeys.key, 'raw'))).limit(1);
  for (let i = 0; i < 6; i++) {
    const first = pick(FIRST);
    await db.insert(s.leads).values({
      organizationId: orgId, reference: `R-${String(2000 + i)}`, journeyId: rawJourney.id,
      firstName: first, lastName: pick(LAST),
      email: `${first.toLowerCase()}.raw${i}@example.com`,
      phone: `+9196${String(10000000 + rnd(89999999)).slice(0, 8)}`,
      primarySourceId: pick(sources.filter((x) => x.organizationId === orgId)).id,
      createdAt: daysAgo(rnd(5)),
    });
  }
  console.log('  6 raw-journey leads awaiting triage');

  /* ── a bulk action with undo data, and some audit history ───────── */
  const [bulk] = await db.insert(s.bulkActions).values({
    organizationId: orgId, type: 'lead_assignment', actorId: members['manager@demo.crm'],
    targetCount: 12, successCount: 12, errorCount: 0, status: 'done',
    undoData: createdLeads.slice(0, 12).map((l) => ({ leadId: l.id, previousAssigneeId: null })) as never,
  }).returning();
  await db.insert(s.bulkActions).values({
    organizationId: orgId, type: 'whatsapp', actorId: members['manager@demo.crm'],
    targetCount: 40, successCount: 37, errorCount: 3, status: 'done',
  });

  await db.insert(s.auditLog).values([
    { organizationId: orgId, category: 'Stage', action: 'Updated', entityId: fresh.id,
      actorId: members['admin@demo.crm'], changes: [{ field: 'slaHours', from: null, to: 4 }] as never,
      ip: '10.0.0.2', deviceClass: 'desktop', occurredAt: daysAgo(2) },
    { organizationId: orgId, category: 'User', action: 'Paused Assignment', entityId: members['counsellor3@demo.crm'],
      actorId: members['manager@demo.crm'], reason: 'On leave until the 20th',
      changes: [{ field: 'assignmentState', from: 'active', to: 'paused' }] as never,
      ip: '10.0.0.5', deviceClass: 'desktop', occurredAt: daysAgo(1) },
    { organizationId: orgId, category: 'Automation', action: 'Created', entityId: bulk.id,
      actorId: members['admin@demo.crm'], changes: [] as never, occurredAt: daysAgo(3) },
  ]);
  console.log('  2 bulk actions, 3 audit entries');

  /* ── a couple of queued jobs so the worker page has content ─────── */
  await db.insert(s.jobs).values([
    { organizationId: orgId, kind: 'sweep_followups', payload: {} as never },
    { organizationId: orgId, kind: 'decay_scores', payload: {} as never },
  ]);

  const counts = await pool.query(
    `SELECT (SELECT count(*) FROM leads WHERE organization_id=$1) AS leads,
            (SELECT count(*) FROM lead_activities WHERE organization_id=$1) AS activities,
            (SELECT count(*) FROM followups WHERE organization_id=$1) AS followups,
            (SELECT count(*) FROM applications WHERE organization_id=$1) AS applications,
            (SELECT count(*) FROM payments WHERE organization_id=$1) AS payments`,
    [orgId],
  );
  console.log('done:', counts.rows[0]);
}

main().then(() => pool.end()).catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });

import { StagePicker } from '@/components/StagePicker';
import Link from 'next/link';
import { OWNERSHIP_REASONS } from '@/lib/leads/ownership';
import { PrivacyTab } from './PrivacyTab';
import { bookSession, recordOutcome } from './session-actions';
import { createLink, createPlan } from '@/app/payments/link-actions';
import { CaseCard } from '@/app/finance/CaseCard';
import { maskPhone, maskEmail } from '@/lib/privacy/mask';
import { setCallEventDisposition } from './call-actions';
import { CALL_DISPOSITIONS } from '@/lib/telephony/dispositions';
import { notFound, redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { and, desc, eq, asc } from 'drizzle-orm';
import { db, pool } from '@/db/client';
import * as s from '@/db/schema';
import { requirePrincipal, requireLeadAccess, requireChildAccess } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Flash, Card, Chip, DataTable, Empty, Note, Stats, fmtDate, fmtDateTime, fmtMoney, StatusPill, relative } from '@/components/ui';
import { canContact, DEFAULT_POLICY } from '@/lib/governance/contact';
import { localHourFor } from '@/lib/governance/clock';
import { updateLeadFields } from './edit-actions';
import { uploadAttachment, deleteAttachment } from './attachment-actions';
import { sendFromLead } from './message-actions';
import { IconMail, IconChat, IconPhone, IconSend, IconFlow, IconUpload } from '@/components/icons';
import { loadFieldOptions } from '@/lib/conditions/options';

export const dynamic = 'force-dynamic';

const TABS = ['overview', 'interests', 'timeline', 'messages', 'notes', 'calls', 'followups',
  'tasks', 'attachments', 'queries', 'applications', 'payments', 'finance', 'sessions', 'privacy'] as const;

/* ───────────────────────────── actions ──────────────────────────── */

async function addNote(formData: FormData) {
  'use server';
  const leadId = String(formData.get('leadId'));
  const { p } = await requireLeadAccess('lead.edit', leadId);
  const body = String(formData.get('body') ?? '').trim();
  if (!body) redirect(`/leads/${leadId}?tab=notes&error=${encodeURIComponent('A note cannot be empty.')}`);
  const { recordActivity } = await import('@/lib/activity/record');
  await recordActivity({
    organizationId: p.organizationId, leadId, type: 'note_added',
    actorId: p.membershipId, body,
  });
  revalidatePath(`/leads/${leadId}`);
}

async function logCall(formData: FormData) {
  'use server';
  const leadId = String(formData.get('leadId'));
  const { p } = await requireLeadAccess('lead.contact', leadId);
  const direction = String(formData.get('direction')) as 'incoming' | 'outgoing';
  const callStatus = String(formData.get('callStatus')) as 'answered' | 'missed' | 'unanswered';
  const durationSeconds = Number(formData.get('duration') ?? 0);
  const note = String(formData.get('note') ?? '').trim();

  // What the call achieved is required — the old product recorded 70,000 calls with the
  // outcome blank on every one.
  const { isDisposition, dispositionMeta } = await import('@/lib/telephony/dispositions');
  const dispRaw = String(formData.get('disposition') ?? '');
  if (!isDisposition(dispRaw)) {
    redirect(`/leads/${leadId}?tab=calls&blocked=${encodeURIComponent('Say what the call achieved before saving it.')}`);
  }
  const dmeta = dispositionMeta(dispRaw)!;
  const nextAtRaw = String(formData.get('nextFollowUp') ?? '');
  const nextAt = nextAtRaw ? new Date(nextAtRaw) : null;
  if ('needsFollowUp' in dmeta && dmeta.needsFollowUp && (!nextAt || Number.isNaN(nextAt.getTime()))) {
    redirect(`/leads/${leadId}?tab=calls&blocked=${encodeURIComponent('A callback request needs a date and time for the callback.')}`);
  }
  if (nextAt) {
    const { followupDateProblem } = await import('@/lib/followups/engine');
    const cbProblem = followupDateProblem(nextAt);
    if (cbProblem) redirect(`/leads/${leadId}?tab=calls&blocked=${encodeURIComponent(cbProblem)}`);
  }

  // Outbound attempts are governed. Inbound is always recorded — the applicant rang us.
  if (direction === 'outgoing') {
    const ctx = (await pool.query(
      `SELECT c.contacts_last_24h, c.contacts_last_7d, c.last_contact_at,
              (l.contact_suppressed_at IS NOT NULL) AS suppressed
         FROM leads l LEFT JOIN lead_counters c ON c.lead_id=l.id
        WHERE l.id=$1 AND l.organization_id=$2`, [leadId, p.organizationId])).rows[0];
    const decision = canContact({
      contactsLast24h: Number(ctx?.contacts_last_24h ?? 0),
      contactsLast7d: Number(ctx?.contacts_last_7d ?? 0),
      lastContactAt: ctx?.last_contact_at ?? null,
      suppressed: ctx?.suppressed === true,
      localHour: await localHourFor(p.organizationId),
      consentWithdrawn: (await (await import('@/lib/consent/ledger')).consentState(leadId, p.organizationId))['calling']?.status === 'withdrawn',
    }, DEFAULT_POLICY);
    // Calls waiting for an outcome: when the organisation requires one, the next call can't start.
    const orgSettings = (await pool.query(`SELECT settings FROM organizations WHERE id=$1`, [p.organizationId])).rows[0]?.settings ?? {};
    if (orgSettings.require_call_outcome) {
      const waiting = Number((await pool.query(
        `SELECT count(*)::int AS n FROM call_events
          WHERE organization_id=$1 AND membership_id=$2 AND disposition IS NULL AND lead_id IS NOT NULL
            AND occurred_at < now() - interval '5 minutes' AND occurred_at > now() - interval '3 days'`,
        [p.organizationId, p.membershipId])).rows[0].n);
      if (waiting) redirect(`/leads/${leadId}?tab=calls&blocked=${encodeURIComponent(`Record the outcome of your ${waiting} earlier call${waiting > 1 ? 's' : ''} before starting another.`)}`);
    }
    // A cap is a judgement call a human may overrule; suppression is not. canContact
    // marks the difference with `overridable`, and honouring it is the whole point of
    // the control — a checkbox in the form must never be able to outrank it.
    const overrideRequested = formData.get('override') === 'on';
    if (!decision.allowed && !(decision.overridable && overrideRequested)) {
      redirect(`/leads/${leadId}?tab=calls&blocked=${encodeURIComponent(decision.message)}`);
    }
    if (!decision.allowed && decision.overridable && overrideRequested) {
      await pool.query(
        `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
         VALUES ($1,'Lead','Updated',$2,$3,'[]'::jsonb,$4)`,
        [p.organizationId, leadId, p.membershipId, `contact cap overridden: ${decision.message}`],
      );
    }
  }

  const { recordActivity } = await import('@/lib/activity/record');
  const call = await recordActivity({
    organizationId: p.organizationId, leadId, type: 'call', actorId: p.membershipId,
    direction, callStatus, durationSeconds, body: note || null, phoneSlot: 'primary',
    callDisposition: dispRaw,
  });
  if (nextAt && !Number.isNaN(nextAt.getTime())) {
    await pool.query(
      `INSERT INTO followups (organization_id, lead_id, assignee_id, due_at, message, status, created_by_id, created_via)
       VALUES ($1,$2,$3,$4,$5,'pending',$6,'ui')`,
      [p.organizationId, leadId, p.membershipId, nextAt, `After call: ${dmeta.label}`, p.membershipId]);
    await pool.query(
      `UPDATE leads SET next_follow_up_at = (SELECT min(due_at) FROM followups WHERE lead_id=$1 AND status='pending') WHERE id=$1`,
      [leadId]);
  }
  if ('withdrawsCalling' in dmeta && dmeta.withdrawsCalling) {
    const { recordConsent } = await import('@/lib/consent/ledger');
    await recordConsent({
      organizationId: p.organizationId, leadId, purposes: ['calling'], status: 'withdrawn',
      channel: 'call_verbal', recordedById: p.membershipId, evidenceRef: `activity:${call.activityId}`,
    });
  }
  revalidatePath(`/leads/${leadId}`);
}

async function moveStage(formData: FormData) {
  'use server';
  const leadId = String(formData.get('leadId'));
  const { p } = await requireLeadAccess('lead.change_stage', leadId);
  const stageId = String(formData.get('stageId'));
  const subStageId = String(formData.get('subStageId') ?? '') || null;
  const note = String(formData.get('note') ?? '').trim() || null;
  const followUpRaw = String(formData.get('followUpAt') ?? '');
  const followUpAt = followUpRaw ? new Date(followUpRaw) : null;
  const { followupDateProblem } = await import('@/lib/followups/engine');
  const fuProblem = followupDateProblem(followUpAt);
  if (fuProblem) redirect(`/leads/${leadId}?move=1&error=${encodeURIComponent(fuProblem)}`);

  const { changeStage } = await import('@/lib/activity/record');
  const r = await changeStage({
    organizationId: p.organizationId, leadId, stageId, subStageId,
    actorId: p.membershipId, note, followUpAt,
  });
  if (!r.ok) redirect(`/leads/${leadId}?error=${encodeURIComponent(r.error)}`);

  const { dispatch } = await import('@/lib/automation/ports');
  await dispatch({ trigger: 'stage_changed', organizationId: p.organizationId, leadId, toStageId: stageId });
  revalidatePath(`/leads/${leadId}`);
}

async function reassign(formData: FormData) {
  'use server';
  const leadId = String(formData.get('leadId'));
  const { p } = await requireLeadAccess('lead.reassign', leadId);
  const to = String(formData.get('assigneeId')) || null;
  const { isOwnershipReason } = await import('@/lib/leads/ownership');
  const reasonRaw = String(formData.get('reason') ?? '');
  const reason = isOwnershipReason(reasonRaw) ? reasonRaw : null;
  const note = String(formData.get('note') ?? '').trim() || null;
  if (!reason) redirect(`/leads/${leadId}?error=${encodeURIComponent('Say why the owner is changing.')}`);
  if (reason === 'manual' && !note) redirect(`/leads/${leadId}?error=${encodeURIComponent('"Other" needs a note explaining the change.')}`);
  // The new owner must be a real, active member of this organization.
  if (to) {
    const ok = (await pool.query(
      `SELECT 1 FROM user_org_memberships WHERE id=$1 AND organization_id=$2 AND state='active'`,
      [to, p.organizationId])).rowCount;
    if (!ok) redirect(`/leads/${leadId}?error=${encodeURIComponent('That user is not an active member of this organization.')}`);
  }
  const { makePorts } = await import('@/lib/automation/ports');
  await makePorts(p.organizationId).assign(leadId, to, { actorId: p.membershipId, actorKind: 'user', reason: reason!, note });
  revalidatePath(`/leads/${leadId}`);
  revalidatePath('/leads');
}

async function addFollowup(formData: FormData) {
  'use server';
  const leadId = String(formData.get('leadId'));
  const { p, lead } = await requireLeadAccess('lead.edit', leadId);
  const dueRaw = String(formData.get('dueAt') ?? '');
  const due = dueRaw ? new Date(dueRaw) : null;
  if (!due || Number.isNaN(due.getTime())) {
    redirect(`/leads/${leadId}?tab=followups&error=${encodeURIComponent('A follow-up needs a valid date and time.')}`);
  }
  const { followupDateProblem } = await import('@/lib/followups/engine');
  const dateProblem = followupDateProblem(due);
  if (dateProblem) redirect(`/leads/${leadId}?tab=followups&error=${encodeURIComponent(dateProblem)}`);
  const message = String(formData.get('message') ?? '').trim() || null;
  const { createFollowup } = await import('@/lib/followups/engine');
  await createFollowup({
    organizationId: p.organizationId, leadId, assigneeId: lead.assigneeId ?? p.membershipId,
    dueAt: due, message, createdById: p.membershipId,
  });
  const { refreshCounters } = await import('@/lib/activity/record');
  await refreshCounters(leadId, p.organizationId);
  revalidatePath(`/leads/${leadId}`);
}

async function completeFollowup(formData: FormData) {
  'use server';
  const id = String(formData.get('id'));
  const { p, leadId: owned } = await requireChildAccess('lead.edit', 'followups', id);
  const leadId = owned ?? String(formData.get('leadId'));
  const { completeFollowupRow } = await import('@/lib/followups/engine');
  await completeFollowupRow({ organizationId: p.organizationId, id, completedById: p.membershipId });
  const { recordActivity, refreshCounters } = await import('@/lib/activity/record');
  await recordActivity({
    organizationId: p.organizationId, leadId, type: 'followup_completed', actorId: p.membershipId,
  });
  await refreshCounters(leadId, p.organizationId);
  revalidatePath(`/leads/${leadId}`);
}

async function addTask(formData: FormData) {
  'use server';
  const leadId = String(formData.get('leadId'));
  const { p } = await requireLeadAccess('lead.edit', leadId);
  const title = String(formData.get('title') ?? '').trim();
  if (!title) redirect(`/leads/${leadId}?tab=tasks&error=${encodeURIComponent('A task needs a title.')}`);
  const dueRaw = String(formData.get('dueAt') ?? '');
  await db.insert(s.tasks).values({
    organizationId: p.organizationId, leadId, assigneeId: p.membershipId, title,
    dueAt: dueRaw ? new Date(dueRaw) : null,
  });
  revalidatePath(`/leads/${leadId}`);
}

async function completeTask(formData: FormData) {
  'use server';
  const id = String(formData.get('id'));
  const { p, leadId: owned } = await requireChildAccess('lead.edit', 'tasks', id);
  await db.update(s.tasks).set({ status: 'done', completedAt: new Date() })
    .where(and(eq(s.tasks.id, id), eq(s.tasks.organizationId, p.organizationId)));
  revalidatePath(`/leads/${owned ?? String(formData.get('leadId'))}`);
}

/* ────────────────────────────── page ────────────────────────────── */

async function SessionList({ leadId, organizationId, canBook }: { leadId: string; organizationId: string; canBook: boolean }) {
  const rows = (await pool.query(
    `SELECT b.*, NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS host FROM session_bookings b
       LEFT JOIN user_org_memberships m ON m.id=b.host_id LEFT JOIN users u ON u.id=m.user_id WHERE b.lead_id=$1 AND b.organization_id=$2 ORDER BY b.scheduled_at DESC`, [leadId, organizationId])).rows;
  return (
    <DataTable rows={rows} getKey={(r) => r.id} empty="No sessions booked." columns={[
      { header: 'When', cell: (r) => fmtDateTime(r.scheduled_at) }, { header: 'Host', cell: (r) => r.host ?? '—' },
      { header: 'Link', cell: (r) => (r.meeting_url ? <a href={r.meeting_url} target="_blank" rel="noreferrer">join</a> : '—') },
      { header: 'Recording consent', cell: (r) => (r.recording_consent_logged ? 'announced' : 'no') },
      { header: 'Status', cell: (r) => r.status.replace('_', ' ') }, { header: 'Outcome', cell: (r) => r.outcome ?? '—' },
      { header: '', cell: (r) => canBook && r.status === 'scheduled' ? (
        <form action={recordOutcome} className="inline">
          <input type="hidden" name="leadId" value={leadId} /><input type="hidden" name="id" value={r.id} />
          <select name="status"><option value="held">held</option><option value="no_show">no show</option><option value="cancelled">cancelled</option></select>
          <input name="outcome" placeholder="Outcome" /><input name="recording_ref" placeholder="Recording ref" />
          <button className="btn sm" type="submit">Save</button>
        </form>) : null },
    ]} />
  );
}

export default async function LeadDetail({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    tab?: string; error?: string; blocked?: string; ok?: string; edit?: string;
    ch?: string; tpl?: string; canOverride?: string; move?: string; reveal?: string;
  }>;
}) {
  const p = await requirePrincipal();
  const { id } = await params;
  const sp = await searchParams;
  const tab = (TABS as readonly string[]).includes(sp.tab ?? '') ? sp.tab! : 'overview';
  const canEdit = p.permissions.has('lead.edit');
  const editing = sp.edit ?? null;

  // A lead outside the caller's record scope must be as invisible here as it is on the
  // list; otherwise 'own' scope is decoration that a pasted URL walks straight past.
  const { leadInScope } = await import('@/lib/auth/guard');
  if (!(await leadInScope(p, id))) notFound();
  const [lead] = await db.select().from(s.leads)
    .where(and(eq(s.leads.id, id), eq(s.leads.organizationId, p.organizationId))).limit(1);
  if (!lead) notFound();

  // Phone and email are masked for anyone without pii.read. Revealing them is allowed for
  // people who work the lead, and every reveal is written to the audit trail.
  const piiOpen = p.permissions.has('pii.read') || (sp.reveal === '1' && p.permissions.has('lead.contact'));
  if (sp.reveal === '1' && !p.permissions.has('pii.read') && p.permissions.has('lead.contact')) {
    await pool.query(
      `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
       VALUES ($1,'Lead','Updated',$2,$3,'[]'::jsonb,'contact details revealed')`,
      [p.organizationId, id, p.membershipId]);
  }
  const shown = (v: string | null, kind: 'phone' | 'email') =>
    v == null ? null : piiOpen ? v : (kind === 'phone' ? maskPhone(v) : maskEmail(v));

  const [counters] = await db.select().from(s.leadCounters).where(eq(s.leadCounters.leadId, id)).limit(1);
  const [score] = await db.select().from(s.leadScores).where(eq(s.leadScores.leadId, id)).limit(1);
  const stages = await db.select().from(s.stages)
    .where(eq(s.stages.organizationId, p.organizationId)).orderBy(asc(s.stages.sortOrder));
  const subStages = await db.select().from(s.subStages).where(eq(s.subStages.organizationId, p.organizationId))
    .orderBy(s.subStages.sortOrder, s.subStages.name);
  const stage = stages.find((x) => x.id === lead.stageId);
  const subStage = subStages.find((x) => x.id === lead.subStageId);

  const activities = await db.select().from(s.leadActivities)
    .where(eq(s.leadActivities.leadId, id)).orderBy(desc(s.leadActivities.occurredAt)).limit(60);
  const notes = activities.filter((a) => a.type === 'note_added');
  const calls = activities.filter((a) => a.type === 'call');
  const waitingCalls = tab === 'calls'
    ? (await pool.query(
        `SELECT id, direction, status, duration_seconds, occurred_at, provider FROM call_events
          WHERE lead_id=$1 AND organization_id=$2 AND disposition IS NULL ORDER BY occurred_at DESC LIMIT 20`,
        [id, p.organizationId])).rows
    : [];
  const followups = await db.select().from(s.followups)
    .where(eq(s.followups.leadId, id)).orderBy(desc(s.followups.dueAt));
  const openFollowUps = followups.filter((f) => f.status === 'pending').length;
  const overdueFollowUps = followups.filter(
    (f) => f.status === 'pending' && f.dueAt && new Date(f.dueAt) < new Date()).length;
  const tasks = await db.select().from(s.tasks).where(eq(s.tasks.leadId, id)).orderBy(desc(s.tasks.createdAt));
  const apps = await db.select().from(s.applications).where(eq(s.applications.leadId, id));
  const pays = await db.select().from(s.payments).where(eq(s.payments.leadId, id)).orderBy(desc(s.payments.createdAt));
  const qs = await db.select().from(s.queries).where(eq(s.queries.leadId, id)).orderBy(desc(s.queries.createdAt));
  const files = await db.select().from(s.attachments).where(eq(s.attachments.leadId, id));

  // Everything the attachments tab needs to be honest: who uploaded each file,
  // how often each has been opened, and the log itself. Loaded only when that
  // tab is the one being looked at — three extra queries on every visit to a
  // lead record is three too many.
  const showFiles = tab === 'attachments';
  const canDownload = p.permissions.has('attachment.download');
  const canConfig = p.permissions.has('config.manage');
  const storageReady = showFiles
    ? await (async () => {
        const { credentialsFor } = await import('@/lib/integrations/store');
        const { toS3Config } = await import('@/lib/storage/s3');
        const c = await credentialsFor(p.organizationId!, 'storage_s3');
        return !!(c && toS3Config(c.all));
      })()
    : false;
  const uploaders = new Map<string, string>(
    showFiles && files.length
      ? (await pool.query(
          `SELECT m.id, NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS name
             FROM user_org_memberships m JOIN users u ON u.id=m.user_id
            WHERE m.organization_id=$1`, [p.organizationId])).rows
          .map((r) => [r.id as string, (r.name as string) ?? 'someone'])
      : []);
  const accesses = showFiles && files.length
    ? (await pool.query(
        `SELECT al.id, al.accessed_at, al.ip, a.file_name,
                NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS actor
           FROM attachment_access_log al
           JOIN attachments a ON a.id = al.attachment_id
           LEFT JOIN user_org_memberships m ON m.id = al.membership_id
           LEFT JOIN users u ON u.id = m.user_id
          WHERE a.lead_id=$1 AND a.organization_id=$2
          ORDER BY al.accessed_at DESC LIMIT 50`, [id, p.organizationId])).rows
    : [];
  const accessCounts = new Map<string, number>(
    showFiles && files.length
      ? (await pool.query(
          `SELECT a.id, count(al.id)::int AS n
             FROM attachments a LEFT JOIN attachment_access_log al ON al.attachment_id = a.id
            WHERE a.lead_id=$1 AND a.organization_id=$2 GROUP BY a.id`, [id, p.organizationId])).rows
          .map((r) => [r.id as string, Number(r.n)])
      : []);

  const sourcesTrail = (await pool.query(
    `SELECT ls.rank, ls.campaign, ls.enquired_at, c.name AS channel, src.name AS source,
            m.name AS medium, tn.name AS course
       FROM lead_sources ls
       LEFT JOIN channels c ON c.id=ls.channel_id
       LEFT JOIN sources src ON src.id=ls.source_id
       LEFT JOIN mediums m ON m.id=ls.medium_id
       LEFT JOIN taxonomy_nodes tn ON tn.id=ls.taxonomy_node_id
      WHERE ls.lead_id=$1 ORDER BY ls.rank`, [id])).rows;
  const prefs = (await pool.query(
    `SELECT lp.rank, tn.name AS course, parent.name AS course_type
       FROM lead_preferences lp
       JOIN taxonomy_nodes tn ON tn.id=lp.taxonomy_node_id
       LEFT JOIN taxonomy_nodes parent ON parent.id=tn.parent_id
      WHERE lp.lead_id=$1 ORDER BY lp.rank`, [id])).rows;

  const fieldRows = (await pool.query(
    `SELECT f.id, f.label, f.type, f.pii_class, f.validation, f.group_id,
            g.name AS group_name, g.sort_order
       FROM fields f LEFT JOIN field_groups g ON g.id=f.group_id
      WHERE f.organization_id=$1 AND f.active AND f.contexts ? 'crm'
        -- These four are columns on the lead, edited in the Contact card. Listing them here
        -- showed a blank copy beside the real value and saved edits to a second, diverging one.
        AND f.key NOT IN ('first_name','last_name','email','phone','alternate_phone')
      ORDER BY g.sort_order NULLS LAST, f.label`, [p.organizationId])).rows;
  // Custom-field options are stored as {value,label} and are the same lists the
  // filter and automation builders read. The record used to treat them as plain
  // strings, which rendered an object as a React child and took the whole edit form
  // down with a 500 — every select-type field in the product was uneditable.
  const fieldOptions = await loadFieldOptions(p.organizationId!);
  const optionsFor = (f: { id: string; validation: unknown }): { value: string; label: string }[] => {
    const fromMap = fieldOptions[`field:${f.id}`];
    if (fromMap?.length) return fromMap;
    const raw = (f.validation as { options?: unknown } | null)?.options;
    if (!Array.isArray(raw)) return [];
    // Tolerate the older plain-string shape rather than failing on it: an install
    // seeded before options carried labels must still open its own records.
    return raw.map((o) => (typeof o === 'string'
      ? { value: o, label: o }
      : { value: String((o as { value: unknown }).value), label: String((o as { label?: unknown; value: unknown }).label ?? (o as { value: unknown }).value) }));
  };
  /** The label a person recognises, for a stored token. */
  const labelFor = (f: { id: string; validation: unknown }, v: unknown) => {
    const opts = optionsFor(f);
    return opts.find((o) => o.value === String(v))?.label ?? String(v);
  };

  const grouped = new Map<string, typeof fieldRows>();
  for (const f of fieldRows) {
    const g = (f.group_name as string) ?? 'Other';
    if (!grouped.has(g)) grouped.set(g, []);
    grouped.get(g)!.push(f);
  }

  const members = (await pool.query(
    `SELECT m.id, u.first_name, u.last_name, r.name AS role, m.assignment_state::text AS astate
       FROM user_org_memberships m JOIN users u ON u.id=m.user_id JOIN roles r ON r.id=m.role_id
      WHERE m.organization_id=$1 AND m.state='active' ORDER BY u.first_name`, [p.organizationId])).rows;

  const data = (lead.data ?? {}) as Record<string, unknown>;
  const name = [lead.firstName, lead.lastName].filter(Boolean).join(' ') || 'Unnamed lead';
  const suppressed = !!lead.contactSuppressedAt || !!subStage?.suppressesContact;
  const contacts24 = counters?.contactsLast24h ?? 0;
  const href = (t: string) => `/leads/${id}?tab=${t}`;

  /* ── messaging ────────────────────────────────────────────────────
     The preview below is produced by the same merge the send uses, against this
     lead's real field values — not a client-side approximation of it. A preview that
     can differ from what goes out is worse than no preview at all.               */
  const { CHANNEL_LABEL, CHANNEL_LIMIT, templatesFor } = await import('@/lib/messaging/outbound');
  const canContactLead = p.permissions.has('lead.contact');
  const channel = (['whatsapp', 'sms', 'email'] as const).includes(sp.ch as never)
    ? (sp.ch as 'whatsapp' | 'sms' | 'email') : 'whatsapp';
  const templates = canContactLead ? await templatesFor(p.organizationId) : [];
  const channelTemplates = templates.filter((t) => t.channel === channel);
  const chosen = sp.tpl ? channelTemplates.find((t) => t.id === sp.tpl) : undefined;

  let draft: { subject: string | null; body: string; missing: string[] } =
    { subject: null, body: '', missing: [] };
  if (chosen) {
    const { mergeContext } = await import('@/lib/messaging/context');
    const { render } = await import('@/lib/messaging/render');
    const mc = await mergeContext(id, p.organizationId);
    if (mc) draft = render(chosen, mc);
  }

  const messages = activities.filter((a) => a.type === 'whatsapp' || a.type === 'sms' || a.type === 'email');
  const msgHref = (ch: string) => `/leads/${id}?tab=messages&ch=${ch}`;
  const digits = piiOpen ? (lead.phone ?? '').replace(/\D/g, '') : '';

  const contactDecision = canContact({
    contactsLast24h: contacts24,
    contactsLast7d: counters?.contactsLast7d ?? 0,
    lastContactAt: counters?.lastContactAt ?? null,
    suppressed,
    localHour: await localHourFor(p.organizationId),
  }, DEFAULT_POLICY);

  return (
    <Shell active="/leads" title={name} principal={p}
      subtitle={`${lead.reference} · created ${fmtDate(lead.createdAt)} · ${relative(lead.updatedAt)}`}>

      {/* The result of the last action, dismissible, where the eye already is.
          Dismissing simply drops the parameter, so a refresh never resurrects a
          message someone has already read and acted on. */}
      <Flash ok={sp.ok} error={sp.error ? `Blocked. ${sp.error}` : undefined} back={href(tab)} />
      {sp.blocked ? <Note tone="danger"><strong>Contact blocked.</strong> {sp.blocked} Tick override to proceed anyway.</Note> : null}

      {/* Four numbers that decide what to do next: how warm they are, how well
          they fit, and how hard we have already pushed. The last one is the
          governance figure, so it turns amber before the policy refuses. */}
      <Stats items={[
        { label: 'Engagement', value: score?.engagement ?? 0, icon: 'scoring',
          hint: score?.band ? `Band: ${score.band}` : 'Not yet scored' },
        { label: 'Fit', value: score?.fit ?? 0, icon: 'taxonomy', hint: 'Course and profile match' },
        { label: 'Contacts in 24h', value: contacts24, icon: 'comms',
          tone: contacts24 > 5 ? 'warn' : undefined,
          hint: contacts24 > 5 ? 'Over the daily limit' : 'Within the daily limit' },
        { label: 'Follow-ups open', value: openFollowUps, icon: 'calendar',
          href: `/leads/${id}?tab=followups`,
          tone: overdueFollowUps ? 'danger' : undefined,
          hint: overdueFollowUps ? `${overdueFollowUps} overdue` : 'None overdue' },
      ]} />

      {suppressed ? (
        <Note tone="danger">
          <strong>Contact suppressed.</strong> This lead sits in a sub-stage marked uncontactable,
          so calls and messages are blocked. Move them to another sub-stage to contact them again.
        </Note>
      ) : !contactDecision.allowed ? (
        <Note><strong>Contact limit reached.</strong> {contactDecision.message}</Note>
      ) : null}

      {/* header actions */}
      <Card>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div className="inline">
            <Chip color={stage?.color ?? '#94a3b8'}>{stage?.name ?? 'No stage'}</Chip>
            {subStage ? <Chip>{subStage.name}</Chip> : null}
            {lead.isReenquiry ? <span className="pill">re-enquiry</span> : null}
            {lead.phoneVerified ? <span className="pill">phone verified</span> : null}
            {lead.emailVerified ? <span className="pill">email verified</span> : null}
          </div>
          <div className="inline">
          {!sp.move ? (
            <Link className="btn p" href={`${href(tab)}${href(tab).includes('?') ? '&' : '?'}move=1`}>
              <IconFlow size={14} /> Move stage
            </Link>
          ) : null}
          <form action={reassign} className="inline">
            <input type="hidden" name="leadId" value={id} />
            <select name="assigneeId" aria-label="Owner" defaultValue={lead.assigneeId ?? ''}>
              <option value="">— unassigned —</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {[m.first_name, m.last_name].filter(Boolean).join(' ')} · {m.role}
                  {m.astate === 'paused' ? ' (paused)' : ''}
                </option>
              ))}
            </select>
            <select name="reason" aria-label="Reason" defaultValue="" required>
              <option value="" disabled>Why?</option>
              {OWNERSHIP_REASONS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
            </select>
            <input name="note" placeholder="Note (required for Other)" aria-label="Reassignment note" style={{ width: 150 }} />
            <button className="btn" type="submit">Reassign</button>
          </form>
          </div>
        </div>
        <div className="row quickrow" style={{ marginTop: 10 }}>
          <span className="muted">{shown(lead.phone, 'phone') ?? 'no phone'} · {shown(lead.email, 'email') ?? 'no email'}</span>
          {!piiOpen && p.permissions.has('lead.contact') ? (
            <Link className="btn sm" href={`${href(tab)}${href(tab).includes('?') ? '&' : '?'}reveal=1`} title="Logged in the audit trail">Reveal contact</Link>
          ) : null}
          {canContactLead ? (
            <span className="quick">
              {/* Dialling is a link the device handles; everything that leaves a record
                  goes through the CRM, so the timeline never has a gap the counsellor
                  has to remember to fill in. */}
              {lead.phone && piiOpen ? (
                <a className="btn sm" href={`tel:${lead.phone}`} title="Dial, then log the call">
                  <IconPhone size={14} /> Call
                </a>
              ) : null}
              {lead.phone ? (
                <>
                  <Link className="btn sm" href={msgHref('whatsapp')}><IconChat size={14} /> WhatsApp</Link>
                  <Link className="btn sm" href={msgHref('sms')}><IconSend size={14} /> SMS</Link>
                </>
              ) : null}
              {lead.email ? (
                <Link className="btn sm" href={msgHref('email')}><IconMail size={14} /> Email</Link>
              ) : null}
              {digits ? (
                <a className="btn sm ghost" href={`https://wa.me/${digits}`} target="_blank" rel="noreferrer"
                   title="Open this chat in WhatsApp — nothing sent there reaches the timeline">
                  Open in WhatsApp ↗
                </a>
              ) : null}
            </span>
          ) : null}
        </div>
      </Card>

      {/* Moving a lead is the most consequential thing on this screen and the
          least frequent — most visits are to read the record or send a message.
          It opens on request rather than occupying the fold on every visit, and
          the current stage is always visible in the strip above it. */}
      {sp.move ? (
      <Card title="Move stage"
        note="Some stages demand a note or a follow-up date before a lead may sit in them."
        actions={<Link className="btn ghost" href={href(tab)}>Cancel</Link>}>
        <form action={moveStage} className="form" style={{ maxWidth: '100%' }}>
          <input type="hidden" name="leadId" value={id} />
          <div className="row">
            <StagePicker
              stages={stages.map((st) => ({ id: st.id, name: st.name, noteRequired: st.noteRequired, followUpRequired: st.followUpRequired }))}
              subStages={subStages.filter((x) => x.active || x.id === lead.subStageId)
                .map((x) => ({ id: x.id, stageId: x.stageId, name: x.name, suppressesContact: x.suppressesContact }))}
              defaultStageId={lead.stageId} defaultSubStageId={lead.subStageId} />
            <label style={{ flex: 1 }}>Follow-up<input type="datetime-local" name="followUpAt" /></label>
          </div>
          <label>Note<textarea name="note" placeholder="What happened, and what happens next" /></label>
          <div><button className="btn p" type="submit">Move stage</button></div>
        </form>
      </Card>
      ) : null}

      <div className="tabs">
        {TABS.map((t) => (
          <Link key={t} href={href(t)} className={t === tab ? 'on' : ''}>
            {t === 'followups' ? 'Follow-ups' : t.charAt(0).toUpperCase() + t.slice(1)}
          </Link>
        ))}
      </div>

      {tab === 'overview' ? (
        <div className="grid2">
          {/* Contact details, editable in place. Editing a lead from the screen you are
              already on is the single most common thing anyone does in a CRM. */}
          <Card title="Contact"
            actions={canEdit ? (
              <Link className="btn sm" href={editing === 'contact' ? `/leads/${id}` : `/leads/${id}?edit=contact`}>
                {editing === 'contact' ? 'Cancel' : 'Edit'}
              </Link>
            ) : undefined}>
            {canEdit && editing === 'contact' ? (
              <form action={updateLeadFields} className="form">
                <input type="hidden" name="leadId" value={id} />
                <div className="row">
                  <label style={{ flex: 1 }}>First name
                    <input type="text" name="core.first_name" defaultValue={lead.firstName ?? ''} /></label>
                  <label style={{ flex: 1 }}>Last name
                    <input type="text" name="core.last_name" defaultValue={lead.lastName ?? ''} /></label>
                </div>
                <div className="row">
                  <label style={{ flex: 1 }}>Phone
                    <input type="tel" name="core.phone" defaultValue={lead.phone ?? ''} /></label>
                  <label style={{ flex: 1 }}>Secondary phone
                    <input type="tel" name="core.alternate_phone" defaultValue={lead.alternatePhone ?? ''} /></label>
                </div>
                <label>Email<input type="email" name="core.email" defaultValue={lead.email ?? ''} /></label>
                <div className="row">
                  <label style={{ flex: 1 }}>State
                    <input type="text" name="core.state_code" defaultValue={lead.stateCode ?? ''} /></label>
                  <label style={{ flex: 1 }}>Country
                    <input type="text" name="core.country_code" defaultValue={lead.countryCode ?? ''} /></label>
                </div>
                <div><button className="btn p" type="submit">Save contact details</button></div>
              </form>
            ) : (
              <>
                <div className="kvrow"><span>Phone</span><span>{shown(lead.phone, 'phone') ?? '—'}</span></div>
                <div className="kvrow"><span>Secondary phone</span><span>{shown(lead.alternatePhone, 'phone') ?? '—'}</span></div>
                <div className="kvrow"><span>Email</span><span>{shown(lead.email, 'email') ?? '—'}</span></div>
                <div className="kvrow"><span>Location</span><span>{[lead.stateCode, lead.countryCode].filter(Boolean).join(', ') || '—'}</span></div>
                <div className="kvrow"><span>Owner</span><span>{members.find((m) => m.id === lead.assigneeId)
                  ? [members.find((m) => m.id === lead.assigneeId)!.first_name, members.find((m) => m.id === lead.assigneeId)!.last_name].filter(Boolean).join(' ')
                  : 'unassigned'}</span></div>
              </>
            )}
          </Card>

          {[...grouped.entries()].map(([group, fs]) => {
            const gid = (fs[0]?.group_id as string | null) ?? 'none';
            const open = editing === `g:${gid}`;
            return (
              <Card key={group} title={group}
                actions={canEdit ? (
                  <Link className="btn sm" href={open ? `/leads/${id}` : `/leads/${id}?edit=g:${gid}`}>
                    {open ? 'Cancel' : 'Edit'}
                  </Link>
                ) : undefined}>
                {canEdit && open ? (
                  <form action={updateLeadFields} className="form">
                    <input type="hidden" name="leadId" value={id} />
                    <input type="hidden" name="groupId" value={gid} />
                    {fs.map((f) => {
                      const v = (f.validation ?? {}) as { oneTimeEdit?: boolean };
                      const opts = optionsFor(f);
                      const current = data[f.id];
                      const locked = !!v.oneTimeEdit && current !== undefined && current !== null && String(current) !== '';
                      const common = { name: `field.${f.id}`, defaultValue: current == null ? '' : String(current) };
                      return (
                        <label key={f.id}>
                          {f.label}
                          {f.pii_class !== 'none' ? <span>{f.pii_class} data</span> : null}
                          {locked ? <span>Set once and cannot be changed.</span> : null}
                          {f.type === 'boolean' ? (
                            <span className="inline">
                              <input type="checkbox" name={`field.${f.id}`} defaultChecked={current === true} disabled={locked} />
                              <span className="muted">Yes</span>
                            </span>
                          ) : f.type === 'multiselect' && opts.length ? (
                            /* Checkboxes rather than a multiple select: no modifier keys,
                               it works on a phone, and what is chosen is visible without
                               scrolling. The same control the public form uses. */
                            <span className="inline" role="group" aria-label={f.label}>
                              {opts.map((o) => {
                                const picked = String(current ?? '').split(',').map((x) => x.trim());
                                return (
                                  <label key={o.value} className="inline" style={{ marginRight: 10 }}>
                                    <input type="checkbox" name={`field.${f.id}`} value={o.value}
                                      defaultChecked={picked.includes(o.value)} disabled={locked} />
                                    <span className="muted">{o.label}</span>
                                  </label>
                                );
                              })}
                            </span>
                          ) : opts.length ? (
                            <select {...common} disabled={locked}>
                              <option value="">— not set —</option>
                              {/* A stored value that is no longer in the configured options
                                  still has to be selectable, or the browser picks a different
                                  option than the server rendered and hydration fails — and the
                                  person silently loses the value by saving the form. */}
                              {[...opts,
                                ...(current != null && String(current) !== ''
                                  && !opts.some((o) => o.value === String(current))
                                  ? [{ value: String(current), label: String(current) }] : [])]
                                .map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                            </select>
                          ) : f.type === 'textarea' ? (
                            <textarea {...common} rows={3} disabled={locked} />
                          ) : (
                            <input
                              type={f.type === 'number' ? 'number' : f.type === 'date' ? 'date'
                                : f.type === 'email' ? 'email' : f.type === 'phone' ? 'tel' : 'text'}
                              {...common} disabled={locked} />
                          )}
                        </label>
                      );
                    })}
                    <div><button className="btn p" type="submit">Save {group.toLowerCase()}</button></div>
                  </form>
                ) : (
                  fs.map((f) => (
                    <div className="kvrow" key={f.id}>
                      <span>{f.label}{f.pii_class !== 'none' ? <span className="pill" style={{ marginLeft: 6 }}>{f.pii_class}</span> : null}</span>
                      <span>{data[f.id] === undefined || data[f.id] === null || data[f.id] === ''
                        ? <span className="muted">—</span>
                        : data[f.id] === true ? 'Yes' : data[f.id] === false ? 'No'
                        // A stored option is an internal token. "working_professional"
                        // is not what anyone chose on the form; the label is.
                        : Array.isArray(data[f.id])
                          ? (data[f.id] as unknown[]).map((x) => labelFor(f, x)).join(', ')
                          : labelFor(f, data[f.id])}</span>
                    </div>
                  ))
                )}
              </Card>
            );
          })}
        </div>
      ) : null}

      {tab === 'interests' ? (
        <>
          <Card title="Attribution trail"
            note="Primary, secondary and tertiary touches, each keeping its own attribution and timestamp.">
            <DataTable rows={sourcesTrail} getKey={(r, i) => String(i)} empty="No attribution recorded."
              columns={[
                { header: 'Rank', cell: (r) => (r.rank === 1 ? 'primary' : r.rank === 2 ? 'secondary' : 'tertiary') },
                { header: 'Channel', cell: (r) => r.channel ?? '—' },
                { header: 'Source', cell: (r) => r.source ?? '—' },
                { header: 'Medium', cell: (r) => r.medium ?? '—' },
                { header: 'Campaign', cell: (r) => r.campaign ?? '—' },
                { header: 'Course enquired', cell: (r) => r.course ?? '—' },
                { header: 'When', cell: (r) => fmtDateTime(r.enquired_at) },
              ]} />
          </Card>
          <Card title="Course preferences" note="Ranked. Fee actions belong to the preference, not to the lead.">
            <DataTable rows={prefs} getKey={(r, i) => String(i)} empty="No preferences recorded."
              columns={[
                { header: 'Rank', cell: (r) => `#${r.rank}` },
                { header: 'Course type', cell: (r) => r.course_type ?? '—' },
                { header: 'Course', cell: (r) => r.course },
              ]} />
          </Card>
        </>
      ) : null}

      {tab === 'timeline' ? (
        <Card title="Everything that has happened"
          note="Each entry shows the points it contributed, so the score explains itself at the point of the activity that caused it.">
          <DataTable rows={activities} getKey={(a) => a.id} empty="No activity yet."
            columns={[
              { header: 'When', cell: (a) => fmtDateTime(a.occurredAt) },
              { header: 'Type', cell: (a) => <Chip>{a.type}</Chip> },
              { header: 'By', cell: (a) => a.actorKind },
              { header: 'Detail', cell: (a) => <span style={{ whiteSpace: 'normal' }}>
                {a.body ?? [a.direction, a.callStatus].filter(Boolean).join(' ') ?? '—'}</span> },
              { header: 'Score', align: 'right', cell: (a) => (a.scoreDelta
                ? <strong className={a.scoreDelta > 0 ? '' : 'danger'}>{a.scoreDelta > 0 ? `+${a.scoreDelta}` : a.scoreDelta}</strong>
                : <span className="muted">0</span>) },
            ]} />
        </Card>
      ) : null}

      {tab === 'messages' ? (
        <>
          {!canContactLead ? (
            <Empty title="Not your permission">
              Messaging a lead needs the contact permission.
            </Empty>
          ) : (
            <>
              <div className="views">
                {(['whatsapp', 'sms', 'email'] as const).map((c) => (
                  <Link key={c} href={msgHref(c)} className={c === channel ? 'on' : ''}>
                    {CHANNEL_LABEL[c]}
                  </Link>
                ))}
              </div>

              <Card
                title={`Send ${CHANNEL_LABEL[channel]}`}
                note={
                  channel === 'email'
                    ? (lead.email ? `To ${lead.email}` : 'This lead has no email address.')
                    : (lead.phone ? `To ${lead.phone}` : 'This lead has no phone number.')
                }
                actions={
                  /* Loading a template is a GET so the merged result is rendered by the
                     server against real field values, and the counsellor can then edit
                     what they are actually about to send. */
                  <form method="get" action={`/leads/${id}`} className="inline">
                    <input type="hidden" name="tab" value="messages" />
                    <input type="hidden" name="ch" value={channel} />
                    <select name="tpl" defaultValue={chosen?.id ?? ''} aria-label="Template">
                      <option value="">— no template, write it —</option>
                      {channelTemplates.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}{t.approval_status === 'approved' ? '' : ` (${t.approval_status})`}
                        </option>
                      ))}
                    </select>
                    <button className="btn sm" type="submit">Load template</button>
                  </form>
                }
              >
                {draft.missing.length ? (
                  <Note tone="warn">
                    <strong>This template has holes for this lead.</strong>{' '}
                    Nothing could fill {draft.missing.map((m) => `{{${m}}}`).join(', ')}.
                    Fill the field on the record or replace the placeholder in the text below —
                    a message with a visible variable in it will not be sent.
                  </Note>
                ) : null}

                <form action={sendFromLead} className="form">
                  <input type="hidden" name="leadId" value={id} />
                  <input type="hidden" name="channel" value={channel} />
                  <input type="hidden" name="templateName" value={chosen?.name ?? ''} />
                  {channel === 'email' ? (
                    <label>Subject
                      <input name="subject" defaultValue={draft.subject ?? ''} placeholder="Subject line" />
                    </label>
                  ) : null}
                  <label>Message
                    <textarea
                      name="body" rows={channel === 'email' ? 10 : 5} required
                      maxLength={CHANNEL_LIMIT[channel]}
                      defaultValue={draft.body}
                      placeholder={`What you want to say. ${CHANNEL_LIMIT[channel].toLocaleString()} characters on ${CHANNEL_LABEL[channel]}.`}
                    />
                  </label>
                  <div className="row" style={{ alignItems: 'center' }}>
                    <button className="btn p" type="submit">
                      <IconSend size={14} /> Send {CHANNEL_LABEL[channel]}
                    </button>
                    {sp.canOverride ? (
                      <label className="inline">
                        <input type="checkbox" name="override" /> <span>Override the contact cap</span>
                      </label>
                    ) : null}
                    <span className="muted">
                      Queued for the worker and written to the timeline. Caps, quiet hours and
                      suppression apply here exactly as they do to a call.
                    </span>
                  </div>
                </form>
              </Card>

              <Card title={`Message history (${messages.length})`}>
                <DataTable
                  rows={messages} getKey={(m) => m.id}
                  empty="Nothing has been sent to this lead yet."
                  columns={[
                    { header: 'When', cell: (m) => fmtDateTime(m.occurredAt) },
                    { header: 'Channel', cell: (m) => CHANNEL_LABEL[m.type as 'whatsapp'] ?? m.type },
                    { header: 'Direction', cell: (m) => m.direction ?? '—' },
                    { header: 'Message', cell: (m) => (
                      <span style={{ whiteSpace: 'pre-wrap' }}>{(m.body ?? '').slice(0, 400)}</span>
                    ) },
                  ]}
                />
              </Card>
            </>
          )}
        </>
      ) : null}

      {tab === 'notes' ? (
        <>
          <Card title="Add a note">
            <form action={addNote} className="form">
              <input type="hidden" name="leadId" value={id} />
              <label>Note<textarea name="body" required placeholder="What did they say?" /></label>
              <div><button className="btn p" type="submit">Save note</button></div>
            </form>
          </Card>
          <Card title={`Notes (${notes.length})`}>
            {notes.length === 0 ? <Empty>No notes yet.</Empty> : notes.map((n) => (
              <div className="kvrow" key={n.id} style={{ alignItems: 'flex-start' }}>
                <span style={{ whiteSpace: 'normal', flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{n.body}</span>
                <span className="muted" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(n.occurredAt)}</span>
              </div>
            ))}
          </Card>
        </>
      ) : null}

      {tab === 'calls' ? (
        <>
          <Stats items={[
            { label: 'Inbound answered', value: counters?.incomingAnswered ?? 0 },
            { label: 'Inbound missed', value: counters?.incomingMissed ?? 0 },
            { label: 'Outbound answered', value: counters?.outgoingAnswered ?? 0 },
            { label: 'Outbound unanswered', value: counters?.outgoingUnanswered ?? 0 },
          ]} />
          <Card title="Log a call"
            note={`Talk time ${Math.round((counters?.totalCallSeconds ?? 0) / 60)} minutes. Outbound attempts are subject to contact governance.`}>
            <form action={logCall} className="form">
              <input type="hidden" name="leadId" value={id} />
              <div className="row">
                <label style={{ flex: 1 }}>Direction
                  <select name="direction"><option value="outgoing">outgoing</option><option value="incoming">incoming</option></select>
                </label>
                <label style={{ flex: 1 }}>Outcome
                  <select name="callStatus">
                    <option value="answered">answered</option>
                    <option value="unanswered">unanswered</option>
                    <option value="missed">missed</option>
                  </select>
                </label>
                <label style={{ flex: 1 }}>Duration (s)<input type="number" name="duration" min="0" defaultValue="0" /></label>
                <label className="inline" style={{ alignSelf: 'center' }}>
                  <input type="checkbox" name="override" /> <span>Override cap</span>
                </label>
              </div>
              <div className="row">
                <label style={{ flex: 2 }}>What did the call achieve?
                  <select name="disposition" required defaultValue="">
                    <option value="" disabled>Choose…</option>
                    {CALL_DISPOSITIONS.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
                  </select>
                </label>
                <label style={{ flex: 1 }}>Call back at<input type="datetime-local" name="nextFollowUp" /></label>
              </div>
              <label>Note<input type="text" name="note" placeholder="Optional" /></label>
              <div><button className="btn p" type="submit">Log call</button></div>
            </form>
          </Card>
          {waitingCalls.length ? (
            <Card title={`Waiting for an outcome (${waitingCalls.length})`} note="Calls the telephony provider logged. Say what each one achieved.">
              <DataTable rows={waitingCalls} getKey={(c) => c.id} empty="" columns={[
                { header: 'When', cell: (c) => fmtDateTime(c.occurred_at) },
                { header: 'Direction', cell: (c) => c.direction },
                { header: 'Duration', align: 'right', cell: (c) => (c.duration_seconds ? `${c.duration_seconds}s` : '—') },
                { header: 'Outcome', cell: (c) => canEdit ? (
                  <form action={setCallEventDisposition} className="inline">
                    <input type="hidden" name="leadId" value={id} />
                    <input type="hidden" name="callEventId" value={c.id} />
                    <select name="disposition" required defaultValue="" aria-label="What did the call achieve?">
                      <option value="" disabled>Choose…</option>
                      {CALL_DISPOSITIONS.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
                    </select>
                    <input type="datetime-local" name="nextFollowUp" aria-label="Call back at" />
                    <button className="btn sm" type="submit">Save</button>
                  </form>
                ) : '—' },
              ]} />
            </Card>
          ) : null}
          <Card title={`Call history (${calls.length})`}>
            <DataTable rows={calls} getKey={(c) => c.id} empty="No calls logged."
              columns={[
                { header: 'When', cell: (c) => fmtDateTime(c.occurredAt) },
                { header: 'Direction', cell: (c) => c.direction ?? '—' },
                { header: 'Outcome', cell: (c) => <StatusPill status={c.callStatus} /> },
                { header: 'Achieved', cell: (c) => ((c as unknown as { callDisposition?: string }).callDisposition ?? '—').replace(/_/g, ' ') },
                { header: 'Duration', align: 'right', cell: (c) => (c.durationSeconds ? `${c.durationSeconds}s` : '—') },
                { header: 'Note', cell: (c) => c.body ?? '—' },
              ]} />
          </Card>
        </>
      ) : null}

      {tab === 'followups' ? (
        <>
          <Card title="Schedule a follow-up">
            <form action={addFollowup} className="form">
              <input type="hidden" name="leadId" value={id} />
              <div className="row">
                <label style={{ flex: 1 }}>Due<input type="datetime-local" name="dueAt" required /></label>
                <label style={{ flex: 2 }}>Message<input type="text" name="message" placeholder="What is this follow-up for?" /></label>
              </div>
              <div><button className="btn p" type="submit">Schedule</button></div>
            </form>
          </Card>
          <Card title={`Follow-ups (${followups.length})`}>
            <DataTable rows={followups} getKey={(f) => f.id} empty="Nothing scheduled."
              columns={[
                { header: 'Due', cell: (f) => {
                  const over = f.status === 'pending' && new Date(f.dueAt) < new Date();
                  return <span className={over ? 'danger' : ''}>{fmtDateTime(f.dueAt)}</span>;
                } },
                { header: 'Message', cell: (f) => f.message ?? '—' },
                { header: 'Status', cell: (f) => <StatusPill status={f.status} /> },
                { header: '', cell: (f) => (f.status === 'pending' ? (
                  <form action={completeFollowup}>
                    <input type="hidden" name="id" value={f.id} />
                    <input type="hidden" name="leadId" value={id} />
                    <button className="btn" type="submit">Complete</button>
                  </form>
                ) : null) },
              ]} />
          </Card>
        </>
      ) : null}

      {tab === 'tasks' ? (
        <>
          <Card title="Add a task">
            <form action={addTask} className="form">
              <input type="hidden" name="leadId" value={id} />
              <div className="row">
                <label style={{ flex: 2 }}>Title<input type="text" name="title" required /></label>
                <label style={{ flex: 1 }}>Due<input type="datetime-local" name="dueAt" /></label>
              </div>
              <div><button className="btn p" type="submit">Add task</button></div>
            </form>
          </Card>
          <Card title={`Tasks (${tasks.length})`}>
            <DataTable rows={tasks} getKey={(t) => t.id} empty="No tasks."
              columns={[
                { header: 'Title', cell: (t) => t.title },
                { header: 'Due', cell: (t) => fmtDateTime(t.dueAt) },
                { header: 'Status', cell: (t) => <StatusPill status={t.status} /> },
                { header: '', cell: (t) => (t.status === 'open' ? (
                  <form action={completeTask}>
                    <input type="hidden" name="id" value={t.id} />
                    <input type="hidden" name="leadId" value={id} />
                    <button className="btn" type="submit">Done</button>
                  </form>
                ) : null) },
              ]} />
          </Card>
        </>
      ) : null}

      {tab === 'attachments' ? (
        <>
          <Card title={`Attachments (${files.length})`}
            note="Mark sheets, ID proofs and anything else this applicant has sent in.">
            <Note tone="ok">
              Files are served only through short-lived signed URLs scoped to an authenticated
              session, and every access is logged against the person who opened it — the log is
              under each file below. Nothing here can be turned into a shareable link.
            </Note>

            {/* The upload control. Storage is an integration like any other, so when
                it is not connected this says so and names the screen that connects
                it, rather than offering a control that fails on submit. */}
            {canEdit ? (
              storageReady ? (
                <form action={uploadAttachment} className="bar" encType="multipart/form-data"
                  style={{ marginBottom: 0 }}>
                  <input type="hidden" name="leadId" value={id} />
                  <input type="file" name="file" required aria-label="File to upload"
                    accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.doc,.docx,.xls,.xlsx" />
                  <select name="documentType" defaultValue="" aria-label="What this document is">
                    <option value="">— what is it? —</option>
                    {['Mark sheet', 'ID proof', 'Address proof', 'Photograph', 'Offer letter',
                      'Payment receipt', 'Other'].map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                  <button className="btn p" type="submit"><IconUpload size={14} /> Upload</button>
                  <span className="muted">PDF, image or Office document, up to 25 MB.</span>
                </form>
              ) : (
                <Note tone="warn">
                  <strong>Object storage is not connected.</strong> Files cannot be uploaded or
                  opened until it is. {canConfig
                    ? <Link href="/admin/integrations?open=storage_s3">Connect it under Integrations</Link>
                    : 'An administrator can set it up under Integrations'}.
                </Note>
              )
            ) : null}

            <DataTable rows={files} getKey={(f) => f.id} empty="No files uploaded yet."
              columns={[
                { header: 'File', cell: (f) => (canDownload && storageReady
                  ? <a href={`/api/attachments/${f.id}`} className="leadname">{f.fileName}</a>
                  : f.fileName) },
                { header: 'Type', cell: (f) => f.documentType ?? f.kind },
                { header: 'Size', align: 'right', cell: (f) => (f.byteSize ? `${Math.round(f.byteSize / 1024)} KB` : '—') },
                { header: 'Uploaded', cell: (f) => fmtDateTime(f.createdAt) },
                { header: 'By', cell: (f) => uploaders.get(f.uploadedById ?? '') ?? <span className="muted">—</span> },
                { header: 'Opened', align: 'right', cell: (f) => {
                  const n = accessCounts.get(f.id) ?? 0;
                  return n ? <span title="Times this file has been opened">{n}</span> : <span className="muted">never</span>;
                } },
                ...(canEdit ? [{
                  header: '',
                  cell: (f: (typeof files)[number]) => (
                    <form action={deleteAttachment} className="inline">
                      <input type="hidden" name="leadId" value={id} />
                      <input type="hidden" name="id" value={f.id} />
                      <button className="btn sm destructive" type="submit">Remove</button>
                    </form>
                  ),
                }] : []),
              ]} />
          </Card>

          {/* The claim above is only worth making if it can be read. */}
          <Card title="Who has opened these files"
            note="Every download, with the person and the address it was opened from.">
            <DataTable rows={accesses} getKey={(a) => String(a.id)} empty="No file has been opened yet."
              columns={[
                { header: 'When', cell: (a) => fmtDateTime(a.accessed_at as string) },
                { header: 'File', cell: (a) => (a.file_name as string) ?? '—' },
                { header: 'Opened by', cell: (a) => (a.actor as string) ?? <span className="muted">unknown</span> },
                { header: 'From', cell: (a) => <code>{(a.ip as string) ?? '—'}</code> },
              ]} />
          </Card>
        </>
      ) : null}

      {tab === 'queries' ? (
        <Card title={`Queries (${qs.length})`}>
          <DataTable rows={qs} getKey={(q) => q.id} empty="No queries from this applicant."
            columns={[
              { header: 'Subject', cell: (q) => q.subject ?? '—' },
              { header: 'Category', cell: (q) => q.category ?? '—' },
              { header: 'Status', cell: (q) => <StatusPill status={q.status} /> },
              { header: 'Raised', cell: (q) => fmtDateTime(q.createdAt) },
            ]} />
        </Card>
      ) : null}

      {tab === 'applications' ? (
        <Card title={`Applications (${apps.length})`}>
          <DataTable rows={apps} getKey={(a) => a.id} empty="No applications."
            columns={[
              { header: 'Reference', cell: (a) => <Link href={`/applications/${a.id}`}>{a.reference ?? a.formName}</Link> },
              { header: 'Status', cell: (a) => <StatusPill status={a.status} /> },
              { header: 'Current step', cell: (a) => a.currentStepTitle ?? '—' },
              { header: 'Offer issued', cell: (a) => fmtDate(a.offerLetterAt) },
              { header: 'Accepted', cell: (a) => fmtDate(a.offerAcceptedAt) },
            ]} />
        </Card>
      ) : null}

      {tab === 'sessions' ? (
        <>
          {p.permissions.has('session.book') ? (
            <Card title="Book a counselling session" note="A link is created by Zoom or Google Meet when one is connected in Integrations. Recording needs consent announced.">
              <form action={bookSession} className="form inline">
                <input type="hidden" name="leadId" value={id} />
                <label>When<input type="datetime-local" name="scheduled_at" required /></label>
                <label style={{ flex: 2 }}>Meeting link (optional)<input name="meeting_url" placeholder="Created automatically if blank" /></label>
                <label className="inline"><input type="checkbox" name="recording_consent" /> Recording announced</label>
                <button className="btn p" type="submit">Book</button>
              </form>
            </Card>) : null}
          <Card title="Sessions">
            <SessionList leadId={id} organizationId={p.organizationId} canBook={p.permissions.has('session.book')} />
          </Card>
        </>
      ) : null}

      {tab === 'finance' ? (
        <CaseCard leadId={id} organizationId={p.organizationId} canManage={p.permissions.has('finance.manage')} />
      ) : null}

      {tab === 'privacy' ? (
        <PrivacyTab leadId={id} organizationId={p.organizationId} canEdit={canEdit} />
      ) : null}

      {tab === 'payments' && p.permissions.has('payment.manage') ? (
        <>
          <Card title="Send a payment link" note="Expires in 7 days and records who sent it. Needs a gateway connected in Integrations.">
            <form action={createLink} className="form">
              <input type="hidden" name="leadId" value={id} />
              <div className="row">
                <label>Fee<select name="component" defaultValue="registration">{['application', 'registration', 'course', 'installment', 'custom'].map((c) => <option key={c} value={c}>{c}</option>)}</select></label>
                <label>Amount<input name="amount" inputMode="decimal" required placeholder="0.00" /></label>
                <label style={{ flex: 2 }}>For<input name="description" placeholder="Course fee" /></label>
              </div>
              <div className="inline">
                <label className="inline"><input type="checkbox" name="send" /> Send it now by</label>
                <select name="channel" defaultValue="whatsapp" aria-label="Send by"><option value="whatsapp">WhatsApp</option><option value="sms">SMS</option><option value="email">email</option></select>
                <button className="btn p" type="submit">Create link</button>
              </div>
            </form>
          </Card>
          <Card title="Installment plan" note="One payment per month from the first due date; each gets its 7-day and 24-hour reminders.">
            <form action={createPlan} className="form inline">
              <input type="hidden" name="leadId" value={id} />
              <label>Total<input name="total" inputMode="decimal" required /></label>
              <label>Installments<input name="count" type="number" min={2} max={24} defaultValue={3} /></label>
              <label>First due<input name="first_due" type="date" required /></label>
              <button className="btn p" type="submit">Create plan</button>
            </form>
          </Card>
        </>
      ) : null}

      {tab === 'payments' ? (
        <Card title={`Payments (${pays.length})`}>
          <DataTable rows={pays} getKey={(x) => x.id} empty="No payments."
            columns={[
              { header: 'Component', cell: (x) => x.component },
              { header: 'Amount', align: 'right', cell: (x) => fmtMoney(x.amount, x.currency) },
              { header: 'Status', cell: (x) => <StatusPill status={x.status} /> },
              { header: 'Due', cell: (x) => fmtDate(x.dueAt) },
              { header: 'Paid', cell: (x) => fmtDate(x.paidAt) },
              { header: 'Reminders', align: 'right', cell: (x) => x.remindersSent },
              { header: 'Plan', cell: (x) => (x.installmentNo ? `#${x.installmentNo}` : '—') },
              { header: 'Link', cell: (x) => (x.linkUrl ? <a href={x.linkUrl} target="_blank" rel="noreferrer">open</a> : '—') },
            ]} />
        </Card>
      ) : null}
    </Shell>
  );
}

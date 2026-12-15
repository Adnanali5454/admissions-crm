import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Stats, Note, fmtDate } from '@/components/ui';
import { pool } from '@/db/client';
import { db } from '@/db/client';
import * as s from '@/db/schema';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';

export const dynamic = 'force-dynamic';

async function saveOrg(formData: FormData) {
  'use server';
  const p = await requirePermission('config.manage');
  const name = String(formData.get('name') ?? '').trim();
  const timezone = String(formData.get('timezone') ?? 'Asia/Kolkata');
  const currency = String(formData.get('currency') ?? 'INR');
  if (!name) return;
  const { db: d } = await import('@/db/client');
  const sch = await import('@/db/schema');
  const [before] = await d.select().from(sch.organizations).where(eq(sch.organizations.id, p.organizationId));
  await d.update(sch.organizations).set({ name, timezone, currency, updatedAt: new Date() })
    .where(eq(sch.organizations.id, p.organizationId));
  await d.insert(sch.auditLog).values({
    organizationId: p.organizationId, category: 'Organisation', action: 'Updated',
    entityId: p.organizationId, actorId: p.membershipId,
    changes: [
      ...(before.name !== name ? [{ field: 'name', from: before.name, to: name }] : []),
      ...(before.timezone !== timezone ? [{ field: 'timezone', from: before.timezone, to: timezone }] : []),
      ...(before.currency !== currency ? [{ field: 'currency', from: before.currency, to: currency }] : []),
    ] as never,
  });
  revalidatePath('/admin');
}

export default async function OrgPage() {
  const p = await requirePermission('config.view');
  const [org] = await db.select().from(s.organizations).where(eq(s.organizations.id, p.organizationId));

  const usage = (await pool.query(
    `SELECT
       (SELECT count(*)::int FROM leads WHERE organization_id=$1 AND deleted_at IS NULL) AS leads,
       (SELECT count(*)::int FROM lead_activities WHERE organization_id=$1) AS activities,
       (SELECT count(*)::int FROM lead_activities WHERE organization_id=$1 AND type='email') AS emails,
       (SELECT count(*)::int FROM lead_activities WHERE organization_id=$1 AND type='whatsapp') AS whatsapp,
       (SELECT count(*)::int FROM lead_activities WHERE organization_id=$1 AND type='sms') AS sms,
       (SELECT count(*)::int FROM user_org_memberships WHERE organization_id=$1 AND state='active') AS seats`,
    [p.organizationId])).rows[0];

  return (
    <Shell active="/admin" title="Organization" principal={p} subtitle={org?.name}>
      <Stats items={[
        { label: 'Leads', value: Number(usage.leads) },
        { label: 'Recorded activities', value: Number(usage.activities) },
        { label: 'Active users', value: Number(usage.seats) },
        { label: 'Created', value: fmtDate(org?.createdAt) },
      ]} />

      <Card title="Channel usage"
        note="Counters without ceilings — metered to control cost and to catch a runaway send early.">
        {[['Email', usage.emails], ['WhatsApp', usage.whatsapp], ['SMS', usage.sms]].map(([label, n]) => (
          <div className="kvrow" key={String(label)}>
            <span>{label}</span><span>{Number(n).toLocaleString()} sent</span>
          </div>
        ))}
      </Card>

      <Note>
        No seat limits, no form limits, no landing-page limits. The thresholds here raise a
        job rather than block a send, so you hear about a runaway before it costs anything and
        never because a cap stopped a student's confirmation going out.
      </Note>

      <Card title="Details">
        <form action={saveOrg} className="form">
          <label>Name<input type="text" name="name" defaultValue={org?.name ?? ''} required /></label>
          <label>Timezone<span>Used for report windows and quiet hours</span>
            <input type="text" name="timezone" defaultValue={org?.timezone ?? 'Asia/Kolkata'} />
          </label>
          <label>Currency<input type="text" name="currency" defaultValue={org?.currency ?? 'INR'} /></label>
          <div><button className="btn p" type="submit">Save</button></div>
        </form>
      </Card>
    </Shell>
  );
}

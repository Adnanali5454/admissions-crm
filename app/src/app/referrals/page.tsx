import Link from 'next/link';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Flash, DataTable, fmtDateTime, StatusPill } from '@/components/ui';
import { pool } from '@/db/client';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { randomBytes } from 'node:crypto';

export const dynamic = 'force-dynamic';

async function makeCode(formData: FormData) {
  'use server';
  const p = await requirePermission('lead.create');
  const who = String(formData.get('referrer_ref') ?? '').trim();
  if (!who) redirect('/referrals?error=Say+who+is+referring');
  const code = `REF-${who.replace(/[^A-Za-z0-9]/g, '').slice(0, 12).toUpperCase() || randomBytes(3).toString('hex').toUpperCase()}`;
  await pool.query(
    `INSERT INTO referrals (organization_id, referrer_type, referrer_ref, code) VALUES ($1,$2,$3,$4) ON CONFLICT (organization_id, code) DO NOTHING`,
    [p.organizationId, String(formData.get('referrer_type') ?? 'learner'), who, code]);
  revalidatePath('/referrals'); redirect(`/referrals?ok=${encodeURIComponent(`Code ${code} created. Put it on the form link as ?ref=${code}.`)}`);
}

async function reward(formData: FormData) {
  'use server';
  const p = await requirePermission('finance.manage');
  // A reward is released only after the referred lead has enrolled — a payout on a mere lead is how self-referral gets paid.
  const r = (await pool.query(
    `SELECT r.id FROM referrals r JOIN leads l ON l.id=r.referred_lead_id JOIN stages st ON st.id=l.stage_id AND st.is_enrollment
      WHERE r.id=$1 AND r.organization_id=$2 AND r.status <> 'rewarded'`, [String(formData.get('id')), p.organizationId])).rows[0];
  if (!r) redirect('/referrals?error=' + encodeURIComponent('A reward is released only after the referred lead has enrolled.'));
  await pool.query(`UPDATE referrals SET status='rewarded' WHERE id=$1`, [r.id]);
  revalidatePath('/referrals'); redirect('/referrals?ok=Reward+released');
}

export default async function ReferralsPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const p = await requirePermission('lead.view');
  const sp = await searchParams;
  const rows = (await pool.query(
    `SELECT r.id, r.code, r.referrer_type, r.referrer_ref, r.status, r.created_at, l.id AS lead_id, l.reference, st.name AS stage, coalesce(st.is_enrollment,false) AS enrolled
       FROM referrals r LEFT JOIN leads l ON l.id=r.referred_lead_id LEFT JOIN stages st ON st.id=l.stage_id WHERE r.organization_id=$1 ORDER BY r.created_at DESC LIMIT 200`, [p.organizationId])).rows;
  return (
    <Shell active="/referrals" title="Referrals" principal={p} subtitle="REF- codes, the lead each one brought, and a reward only after enrolment">
      <Flash ok={sp.ok} error={sp.error} back="/referrals" />
      {p.permissions.has('lead.create') ? (
        <Card title="New referral code" note="Give the code to the referrer; a lead arriving with ?ref=CODE (form, link or API) is attached to it.">
          <form action={makeCode} className="form inline">
            <select name="referrer_type"><option value="learner">Learner</option><option value="partner">Partner</option><option value="staff">Staff</option><option value="other">Other</option></select>
            <input name="referrer_ref" placeholder="Learner id or name" required /><button className="btn p" type="submit">Create code</button>
          </form>
        </Card>) : null}
      <Card title={`Referrals (${rows.length})`}>
        <DataTable rows={rows} getKey={(r) => r.id} empty="No referral codes yet." columns={[
          { header: 'Code', cell: (r) => <code>{r.code}</code> }, { header: 'Referrer', cell: (r) => `${r.referrer_type}: ${r.referrer_ref}` },
          { header: 'Lead', cell: (r) => r.lead_id ? <Link href={`/leads/${r.lead_id}`}>{r.reference}</Link> : '—' }, { header: 'Stage', cell: (r) => r.stage ?? '—' },
          { header: 'Status', cell: (r) => <StatusPill status={r.status} /> }, { header: 'Created', cell: (r) => fmtDateTime(r.created_at) },
          { header: '', cell: (r) => r.enrolled && r.status !== 'rewarded' && p.permissions.has('finance.manage') ? <form action={reward}><input type="hidden" name="id" value={r.id} /><button className="btn sm" type="submit">Release reward</button></form> : null },
        ]} />
      </Card>
    </Shell>
  );
}

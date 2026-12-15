import { pool } from '@/db/client';
import { nextRung, DUNNING_LADDER } from './dunning';
import { sendMessage } from './outbound';

/**
 * Walk every unpaid fee with a due date and send at most the one rung it is owed.
 *
 * It lives here rather than inside the worker so it can be run directly by a test and
 * by a future "chase now" button, and so the worker handler stays four lines. The
 * rules it must hold to:
 *
 *  - `payments.reminders_sent` is the ladder's position. A rung refused for a reason
 *    that will pass — a cap, quiet hours, a suppressed stage — is left unspent and is
 *    offered again next sweep. Burning a rung on a message nobody received would be
 *    the worst outcome.
 *  - A rung refused because the lead has no address on that channel is a different
 *    thing: it will never pass. That rung is spent and the next one is tried in the
 *    same sweep. Without this, a lead with no email address stalls forever on the
 *    email rung and never reaches the final notice — the ladder quietly stops working
 *    for exactly the people it was built to chase.
 *  - the increment re-checks the counter it read, so two overlapping sweeps cannot
 *    double-advance the same payment.
 *  - a rung whose template is missing holds the payment where it is and logs loudly,
 *    rather than skipping ahead and sending a final notice to someone who never got a
 *    courtesy reminder.
 */
export interface DunningResult {
  sent: number;
  held: number;
  /** Why each held payment was held, for the log and for a test to assert on. */
  reasons: string[];
}

export async function runDunningSweep(now: Date = new Date()): Promise<DunningResult> {
  const due = await pool.query(
    `SELECT pm.id, pm.organization_id, pm.lead_id, pm.amount, pm.currency,
            pm.component::text AS component, pm.status::text AS status,
            pm.due_at, pm.reminders_sent, pm.link_url
       FROM payments pm
       JOIN leads l ON l.id = pm.lead_id AND l.deleted_at IS NULL
      WHERE pm.status = 'pending' AND pm.due_at IS NOT NULL
        AND pm.reminders_sent < $1
      ORDER BY pm.due_at
      LIMIT 200`, [DUNNING_LADDER.length]);

  let sent = 0; let held = 0; const reasons: string[] = [];

  for (const pm of due.rows) {
    let cursor = Number(pm.reminders_sent);

    // Spend the counter only through this one statement, which re-checks the value it
    // read. Two overlapping sweeps therefore cannot double-advance the same payment.
    const spend = async (from: number) => Boolean((await pool.query(
      `UPDATE payments SET reminders_sent = reminders_sent + 1
        WHERE id = $1 AND reminders_sent = $2`, [pm.id, from])).rowCount);

    // At most one message per payment per sweep. The loop exists only to step over
    // rungs that could never be delivered to this particular lead.
    for (let guard = 0; guard < DUNNING_LADDER.length; guard++) {
      const rung = nextRung({ status: pm.status, dueAt: pm.due_at, remindersSent: cursor }, now);
      if (!rung) break;

      const tpl = (await pool.query(
        `SELECT id FROM templates
          WHERE organization_id=$1 AND channel=$2 AND key=$3 AND active = true`,
        [pm.organization_id, rung.channel, rung.templateKey])).rows[0];
      if (!tpl) {
        held++;
        reasons.push(`rung ${rung.step}: no ${rung.channel} template "${rung.templateKey}"`);
        break;
      }

      const amount = new Intl.NumberFormat('en-IN', {
        style: 'currency', currency: pm.currency || 'INR', maximumFractionDigits: 0,
      }).format(Number(pm.amount));

      const r = await sendMessage({
        organizationId: pm.organization_id,
        leadId: pm.lead_id,
        channel: rung.channel,
        templateId: tpl.id,
        actorId: null,
        actorKind: 'system',
        // A scheduler never overrides a contact cap. A counsellor deciding to try once
        // more is judgement; a loop deciding it is how a lead collects 676 attempts.
        override: false,
        reason: `dunning rung ${rung.step}: ${rung.label}`,
        extra: {
          amount,
          due_date: new Date(pm.due_at).toLocaleDateString('en-GB',
            { day: '2-digit', month: 'short', year: 'numeric' }),
          component: pm.component,
          link: pm.link_url ?? undefined,
        },
      });

      if (r.ok) {
        if (await spend(cursor)) sent++;
        break;
      }

      // No number, or no email address: permanent for this lead on this channel. The
      // rung is spent and the next one is tried now, rather than the payment sitting
      // on a rung that can never be delivered.
      if (r.code === 'no_address') {
        reasons.push(`rung ${rung.step} skipped: ${r.message}`);
        if (!(await spend(cursor))) break;
        cursor += 1;
        continue;
      }

      held++;
      reasons.push(`rung ${rung.step}: ${r.message}`);
      break;
    }
  }

  return { sent, held, reasons };
}

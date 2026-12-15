/**
 * The messages the system sends on its own initiative.
 *
 * Every one of these has a built-in fallback, which is the original's design and
 * the right one: the system always has something to send, so a binding is an
 * improvement rather than a prerequisite. A product that cannot issue a receipt
 * until somebody configures a receipt template is a product that silently sends
 * nothing and looks fine on every screen.
 *
 * The fallbacks are deliberately plain. They are correct, they merge the values
 * they need, and they read as though a person wrote them — which is the bar a
 * default has to clear, because a proportion of deployments will never replace it.
 */

export interface SystemEvent {
  key: string;
  label: string;
  /** What fires it, in words, so the screen does not need a manual. */
  when: string;
  channels: ('email' | 'sms' | 'whatsapp')[];
  fallback: { subject?: string; body: string };
}

export const SYSTEM_EVENTS: SystemEvent[] = [
  {
    key: 'welcome',
    label: 'Welcome',
    when: 'A lead is created from a form, an import or a call.',
    channels: ['email', 'sms', 'whatsapp'],
    fallback: {
      subject: 'Thanks for getting in touch with {{org_name}}',
      body: 'Hi {{first_name}},\n\nThanks for your enquiry about {{course}}. Your reference is {{reference}}.\n\n{{counsellor_first_name}} will be in touch shortly. If anything is urgent, reply to this message.\n\n{{org_name}}',
    },
  },
  {
    key: 'otp',
    label: 'Sign-in code',
    when: 'An applicant asks for a code to sign in to the portal.',
    channels: ['email', 'sms'],
    fallback: {
      subject: 'Your sign-in code',
      body: 'Your code is {{code}}. It expires in ten minutes.\n\nIf you did not ask for it, ignore this message — nobody can sign in without it.',
    },
  },
  {
    key: 'payment_receipt',
    label: 'Payment receipt',
    when: 'A payment settles.',
    channels: ['email', 'whatsapp'],
    fallback: {
      subject: 'Receipt — {{org_name}}',
      body: 'Hi {{first_name}},\n\nWe have received your payment. Your reference is {{reference}}.\n\nKeep this message — it is your receipt.\n\n{{org_name}}',
    },
  },
  {
    key: 'application_fee',
    label: 'Application fee due',
    when: 'An application is submitted and an application fee is raised.',
    channels: ['email', 'whatsapp', 'sms'],
    fallback: {
      subject: 'Confirm your application — {{org_name}}',
      body: 'Hi {{first_name}},\n\nYour application {{reference}} is with us. To confirm it, the application fee is due.\n\n{{payment_link}}\n\n{{org_name}}',
    },
  },
  {
    key: 'course_fee',
    label: 'Course fee due',
    when: 'A course fee is raised against an accepted offer.',
    channels: ['email', 'whatsapp'],
    fallback: {
      subject: 'Your place on {{course}}',
      body: 'Hi {{first_name}},\n\nTo confirm your place on {{course}}, the course fee is now due.\n\n{{payment_link}}\n\nIf the amount is not what you expected, reply before you pay and we will check it.\n\n{{org_name}}',
    },
  },
  {
    key: 'installment_reminder',
    label: 'Instalment reminder',
    when: 'An instalment is approaching its due date.',
    channels: ['email', 'whatsapp', 'sms'],
    fallback: {
      subject: 'A reminder about your next instalment',
      body: 'Hi {{first_name}},\n\nYour next instalment for {{course}} is due shortly.\n\n{{payment_link}}\n\nIf the timing is difficult, tell us — it is usually easier to move a date than to miss one.\n\n{{org_name}}',
    },
  },
  {
    key: 'offer_issued',
    label: 'Offer issued',
    when: 'An application reaches Offered.',
    channels: ['email', 'whatsapp'],
    fallback: {
      subject: 'An offer from {{org_name}}',
      body: 'Hi {{first_name}},\n\nWe are pleased to offer you a place on {{course}}. Your reference is {{reference}}.\n\nYour offer letter is attached, and {{counsellor_first_name}} can answer anything about the next steps.\n\n{{org_name}}',
    },
  },
  {
    key: 'application_reopened',
    label: 'Application re-opened',
    when: 'Fields on a submitted application are unlocked for the applicant to correct.',
    channels: ['email', 'whatsapp'],
    fallback: {
      subject: 'One thing to update on your application',
      body: 'Hi {{first_name}},\n\nWe need one detail updated on application {{reference}}. Sign in to the portal and it will be waiting for you — nothing else has changed.\n\n{{org_name}}',
    },
  },
];

export const EVENT_BY_KEY = new Map(SYSTEM_EVENTS.map((e) => [e.key, e]));

/**
 * The template to use for an event, or the built-in.
 *
 * Returns the fallback rather than null when nothing is bound, and also when the
 * bound template has been archived or retired — a binding pointing at a retired
 * template is the case that otherwise sends nothing at all, silently, months after
 * somebody tidied up the template list.
 */
export async function templateForEvent(
  organizationId: string,
  eventKey: string,
  channel: string,
): Promise<{ templateId: string | null; subject: string | null; body: string; source: 'bound' | 'built-in' }> {
  const { pool } = await import('@/db/client');
  const event = EVENT_BY_KEY.get(eventKey);
  if (!event) throw new Error(`Unknown system event "${eventKey}".`);

  const row = (await pool.query(
    `SELECT t.id, t.subject, t.body
       FROM template_bindings b
       JOIN templates t ON t.id = b.template_id
      WHERE b.organization_id=$1 AND b.event_key=$2 AND b.channel=$3
        AND t.active AND t.archived_at IS NULL
        AND (t.channel <> 'whatsapp' OR t.approval_status = 'approved')`,
    [organizationId, eventKey, channel])).rows[0];

  if (row) {
    return { templateId: row.id as string, subject: (row.subject as string) ?? null, body: row.body as string, source: 'bound' };
  }
  return {
    templateId: null,
    subject: event.fallback.subject ?? null,
    body: event.fallback.body,
    source: 'built-in',
  };
}

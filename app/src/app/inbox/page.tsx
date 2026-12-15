import Link from 'next/link';
import { scopeClause, requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Stats, Note, Flash, Avatar, Empty, relative, fmtDateTime } from '@/components/ui';
import { IconSend, IconExternal, IconChat } from '@/components/icons';
import { replyOnWhatsapp } from './actions';
import { pool } from '@/db/client';

import { showPhone } from '@/lib/privacy/mask';
export const dynamic = 'force-dynamic';

/**
 * The WhatsApp inbox.
 *
 * It used to be a table of messages with a Reply button per row, which is a
 * spreadsheet of a conversation rather than a conversation. Nobody triaging
 * replies wants to read one row per message across six columns; they want the
 * list of people on the left and what was said on the right.
 *
 * Two panes, server-rendered, selected by ?lead= in the URL — so a thread can
 * be linked to, refreshed and handed to a colleague. No client state at all.
 */
export default async function InboxPage({ searchParams }: {
  searchParams: Promise<{ error?: string; ok?: string; lead?: string }>;
}) {
  const p = await requirePermission('lead.view');
  const params: unknown[] = [p.organizationId];
  const scope = scopeClause(p, 'l', 2);
  if (scope.params.length) params.push(...scope.params);

  const sp = await searchParams;
  const canReply = p.permissions.has('lead.contact');

  const threads = (await pool.query(
    `SELECT DISTINCT ON (l.id) l.id AS lead_id, l.first_name, l.last_name, l.phone,
            a.occurred_at, a.body, a.actor_kind,
            (SELECT count(*) FROM lead_activities x
              WHERE x.lead_id=l.id AND x.type='whatsapp' AND x.actor_kind='applicant')::int AS inbound
       FROM lead_activities a JOIN leads l ON l.id=a.lead_id
      WHERE a.organization_id=$1 AND ${scope.sql} AND a.type='whatsapp'
      ORDER BY l.id, a.occurred_at DESC`, params)).rows
    .sort((x, y) => new Date(y.occurred_at).getTime() - new Date(x.occurred_at).getTime());

  const totals = (await pool.query(
    `SELECT count(*) FILTER (WHERE a.type='whatsapp')::int AS messages,
            count(DISTINCT a.lead_id) FILTER (WHERE a.type='whatsapp')::int AS threads,
            count(*) FILTER (WHERE a.type='whatsapp' AND a.actor_kind='applicant')::int AS inbound
       FROM lead_activities a JOIN leads l ON l.id=a.lead_id
      WHERE a.organization_id=$1 AND ${scope.sql}`, params)).rows[0];

  // The open thread, and only if it is one this person can already see: the id
  // comes from the URL, so it is checked against the scoped list rather than
  // trusted. An id that is not in the list simply opens nothing.
  const open = sp.lead ? threads.find((t) => t.lead_id === sp.lead) : undefined;
  const messages = open
    ? (await pool.query(
        `SELECT id, body, actor_kind, occurred_at, direction
           FROM lead_activities
          WHERE organization_id=$1 AND lead_id=$2 AND type='whatsapp'
          ORDER BY occurred_at ASC LIMIT 200`, [p.organizationId, open.lead_id])).rows
    : [];

  const name = (t: { first_name?: unknown; last_name?: unknown }) =>
    [t.first_name, t.last_name].filter(Boolean).join(' ') || 'Unnamed';

  return (
    <Shell active="/inbox" title="WhatsApp" principal={p}
      subtitle={`${totals.threads} conversations · ${totals.messages} messages`}>

      <Flash ok={sp.ok} error={sp.error} back={open ? `/inbox?lead=${open.lead_id}` : '/inbox'} />

      <Stats items={[
        { label: 'Conversations', value: Number(totals.threads), icon: 'whatsapp' },
        { label: 'Messages', value: Number(totals.messages), icon: 'templates' },
        { label: 'Inbound replies', value: Number(totals.inbound), icon: 'comms',
          hint: 'Each one raises the engagement score' },
      ]} />

      {threads.length === 0 ? (
        <Empty title="No WhatsApp conversations yet">
          Messages sent from a lead record or by an automation appear here, and so do the replies.
        </Empty>
      ) : (
        <div className="inbox">
          {/* ── who has written ─────────────────────────────────── */}
          <div className="inbox-list">
            {threads.map((t) => {
              const on = open?.lead_id === t.lead_id;
              const inbound = t.actor_kind === 'applicant';
              return (
                <Link key={t.lead_id} href={on ? '/inbox' : `/inbox?lead=${t.lead_id}`}
                  className={`thread${on ? ' on' : ''}`}>
                  <Avatar name={name(t)} large />
                  <div className="thread-body">
                    <div className="thread-top">
                      <b>{name(t)}</b>
                      <span className="when">{relative(t.occurred_at)}</span>
                    </div>
                    <div className="thread-prev">
                      {inbound ? null : <span className="out">You:</span>}
                      {t.body ?? '—'}
                    </div>
                  </div>
                  {/* A reply nobody has answered is the only thing on this screen
                      worth a badge. Outbound counts are not news. */}
                  {Number(t.inbound) > 0 ? <span className="thread-badge">{t.inbound}</span> : null}
                </Link>
              );
            })}
          </div>

          {/* ── what was said ───────────────────────────────────── */}
          <div className="inbox-thread">
            {!open ? (
              <div className="inbox-none">
                <IconChat size={26} />
                <div>Pick a conversation to read it.</div>
              </div>
            ) : (
              <>
                <div className="thread-head">
                  <Avatar name={name(open)} large />
                  <div>
                    <b>{name(open)}</b>
                    <div className="muted">{open.phone ? showPhone(p.permissions, open.phone) : 'no phone on file'}</div>
                  </div>
                  <Link className="btn sm" href={`/leads/${open.lead_id}`}>
                    <IconExternal size={13} /> Open the record
                  </Link>
                </div>

                {/* Newest first in the markup: the container reverses the axis so
                    the thread opens at the most recent message without JavaScript. */}
                <div className="thread-msgs">
                  {[...messages].reverse().map((m) => {
                    const inbound = m.actor_kind === 'applicant' || m.direction === 'incoming';
                    return (
                      <div key={m.id as string} className={`bubble${inbound ? ' in' : ' out'}`}>
                        <div className="b">{(m.body as string) ?? '—'}</div>
                        <time dateTime={new Date(m.occurred_at as string).toISOString()}>
                          {fmtDateTime(m.occurred_at as string)}
                        </time>
                      </div>
                    );
                  })}
                </div>

                {canReply ? (
                  <form action={replyOnWhatsapp} className="thread-reply">
                    <input type="hidden" name="leadId" value={open.lead_id} />
                    <textarea name="body" rows={2} required maxLength={4096}
                      aria-label={`Reply to ${name(open)}`}
                      placeholder={`Reply to ${name(open)}…`} />
                    <div className="bar" style={{ margin: 0 }}>
                      <label className="inline">
                        <input type="checkbox" name="override" /> <span>Override the contact cap</span>
                      </label>
                      <button className="btn p" type="submit" style={{ marginLeft: 'auto' }}>
                        <IconSend size={14} /> Queue reply
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="thread-reply muted">You do not have permission to send messages.</div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      <Note>
        Previews show the resolved message rather than the template slug, so you can see what
        the student was actually sent without opening the thread. Inbound replies raise the
        engagement score and notify the owning counsellor. A reply is written to the conversation
        and queued for delivery — if no WhatsApp provider is connected yet it waits rather than
        failing, and sends the moment credentials exist.
      </Note>
    </Shell>
  );
}

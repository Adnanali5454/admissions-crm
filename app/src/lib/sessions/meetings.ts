/**
 * Counselling sessions: a booked time with a meeting link and a recorded outcome.
 *
 * "Scheduled for VC" used to be a sub-stage with nothing behind it, which is how a session
 * program ended up resting on screenshots that could be faked. A booking here has a host, a
 * time, a link created by Zoom or Google Meet (when connected), whether recording consent was
 * announced, and an outcome — so a session can be verified rather than claimed.
 */
import { credentialsFor } from '@/lib/integrations/store';

export async function createMeeting(organizationId: string, topic: string, startsAt: Date, minutes = 30): Promise<{ url: string; provider: string } | null> {
  const zoom = await credentialsFor(organizationId, 'zoom_meetings');
  if (zoom) {
    const v = zoom.all;
    const tok = await fetch(`https://zoom.us/oauth/token?grant_type=account_credentials&account_id=${encodeURIComponent(v.account_id)}`, {
      method: 'POST', headers: { authorization: `Basic ${Buffer.from(`${v.client_id}:${v.client_secret}`).toString('base64')}` }, signal: AbortSignal.timeout(15_000) });
    const t = await tok.json() as { access_token?: string };
    if (!tok.ok || !t.access_token) throw new Error('Zoom refused the credentials.');
    const res = await fetch('https://api.zoom.us/v2/users/me/meetings', {
      method: 'POST', headers: { authorization: `Bearer ${t.access_token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ topic, type: 2, start_time: startsAt.toISOString(), duration: minutes, settings: { join_before_host: false } }), signal: AbortSignal.timeout(15_000) });
    const m = await res.json() as { join_url?: string };
    if (!res.ok || !m.join_url) throw new Error('Zoom did not create the meeting.');
    return { url: m.join_url, provider: 'zoom' };
  }
  const g = await credentialsFor(organizationId, 'google_meet');
  if (g) {
    const v = g.all;
    const tok = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: v.client_id, client_secret: v.client_secret, refresh_token: v.refresh_token, grant_type: 'refresh_token' }), signal: AbortSignal.timeout(15_000) });
    const t = await tok.json() as { access_token?: string };
    if (!tok.ok || !t.access_token) throw new Error('Google refused the credentials.');
    const end = new Date(startsAt.getTime() + minutes * 60000);
    const res = await fetch(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(v.calendar_id || 'primary')}/events?conferenceDataVersion=1`, {
      method: 'POST', headers: { authorization: `Bearer ${t.access_token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ summary: topic, start: { dateTime: startsAt.toISOString() }, end: { dateTime: end.toISOString() },
        conferenceData: { createRequest: { requestId: `bc-${Date.now()}`, conferenceSolutionKey: { type: 'hangoutsMeet' } } } }), signal: AbortSignal.timeout(15_000) });
    const e = await res.json() as { hangoutLink?: string };
    if (!res.ok || !e.hangoutLink) throw new Error('Google did not create the event.');
    return { url: e.hangoutLink, provider: 'google_meet' };
  }
  return null;
}

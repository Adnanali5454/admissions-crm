import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Empty, Note } from '@/components/ui';

export const dynamic = 'force-dynamic';

export default async function ChatPage() {
  const p = await requirePermission('lead.view');
  return (
    <Shell active="/chat" title="Chatbot" principal={p} subtitle="Guided conversations and bot handoff">
      <Note>
        Deliberately not built yet. Routing the WhatsApp messages real people are already
        sending is worth more than a bot with no traffic, so the inbox came first. When there is
        enough inbound volume to justify deflecting some of it, this is where that lives.
      </Note>
      <Card title="What this will be"
        note="Two surfaces, kept separate on purpose — the one good structural idea in the original.">
        <div className="kvrow"><span><strong>Chat flows</strong> — deterministic, scripted</span><span className="muted">book a callback, collect a document</span></div>
        <div className="kvrow"><span><strong>Chatbot</strong> — LLM-backed, open questions</span><span className="muted">fees, eligibility, schedule</span></div>
        <div className="kvrow"><span><strong>Handoff</strong></span><span className="muted">full transcript lands on the lead timeline</span></div>
      </Card>
      <Card title="Conversations"><Empty>No chatbot conversations. Connect a channel to begin.</Empty></Card>
    </Shell>
  );
}

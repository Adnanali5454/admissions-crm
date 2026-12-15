import { AuditView } from '../../audit/view';

export const dynamic = 'force-dynamic';

export default function Page(props: Parameters<typeof AuditView>[0]) {
  return AuditView(props, '/admin/audit');
}

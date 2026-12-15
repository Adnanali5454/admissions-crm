import { AuditView, type AuditProps } from './view';

export const dynamic = 'force-dynamic';

export default function Page(props: AuditProps) {
  return AuditView(props, '/audit');
}

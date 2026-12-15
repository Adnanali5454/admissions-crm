import { CouponsView } from './view';

export const dynamic = 'force-dynamic';

export default function Page(props: { searchParams: Promise<{ tab?: string; adj?: string; q?: string }> }) {
  return CouponsView(props, '/coupons');
}

import { CouponsView } from '../../coupons/view';

export const dynamic = 'force-dynamic';

export default function Page(props: Parameters<typeof CouponsView>[0]) {
  return CouponsView(props, '/admin/coupons');
}

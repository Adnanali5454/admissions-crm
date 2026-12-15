export const dynamic = 'force-dynamic';

import { redirect } from 'next/navigation';
import { currentPrincipal } from '@/lib/auth/session';

export default async function Home() {
  const p = await currentPrincipal();
  redirect(p ? '/leads' : '/login');
}

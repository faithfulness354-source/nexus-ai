import { redirect } from 'next/navigation';
import { safeCallback, withCallback } from '@/lib/entry-gate';

export const dynamic = 'force-dynamic';

type Params = { nexus_token?: string; type?: string; callbackUrl?: string };

/** Older emailed links land here. Password resets now use a code, so everything else goes to the reset form. */
export default async function AuthCallbackPage({ searchParams }: { searchParams: Promise<Params> }) {
  const { nexus_token, type, callbackUrl } = await searchParams;
  const next = safeCallback(callbackUrl);
  if (type === 'magic' && typeof nexus_token === 'string' && nexus_token) {
    const q = new URLSearchParams({ token: nexus_token });
    if (next !== '/') q.set('callbackUrl', next);
    redirect(`/magic-link?${q}`);
  }
  redirect(withCallback('/reset-password', next));
}

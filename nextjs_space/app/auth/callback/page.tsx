import { redirect } from 'next/navigation';
import { AuthLayout } from '@/components/layouts/auth-layout';
import { RecoveryLanding } from '@/components/auth/recovery-link';
import { safeCallback } from '@/lib/entry-gate';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Verifying your link · NexusAI', referrer: 'no-referrer' };

type Params = { nexus_token?: string; type?: string; callbackUrl?: string };

/** Landing page for every recovery email. Supabase proofs are read in the browser because they can sit in the URL fragment. */
export default async function AuthCallbackPage({ searchParams }: { searchParams: Promise<Params> }) {
  const { nexus_token, type, callbackUrl } = await searchParams;
  const next = safeCallback(callbackUrl);
  if (typeof nexus_token === 'string' && nexus_token) {
    const q = new URLSearchParams({ token: nexus_token });
    if (next !== '/') q.set('callbackUrl', next);
    redirect(`${type === 'magic' ? '/magic-link' : '/reset-password'}?${q}`);
  }
  return (
    <AuthLayout title="Account verification" description="Confirming the link from your email.">
      <RecoveryLanding kind="reset" callbackUrl={next} required />
    </AuthLayout>
  );
}

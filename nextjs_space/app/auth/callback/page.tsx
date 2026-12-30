import { redirect } from 'next/navigation';
import { AuthLayout } from '@/components/layouts/auth-layout';
import { RecoveryLanding } from '@/components/auth/recovery-link';
import { safeCallback } from '@/lib/entry-gate';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Verifying your link · NexusAI', referrer: 'no-referrer' };

type Params = { nexus_token?: string; type?: string; callbackUrl?: string; error?: string; error_code?: string; error_description?: string };

/** Landing page for every recovery email. Supabase proofs are read in the browser because they can sit in the URL fragment. */
export default async function AuthCallbackPage({ searchParams }: { searchParams: Promise<Params> }) {
  const { nexus_token, type, callbackUrl, error, error_code, error_description } = await searchParams;
  const next = safeCallback(callbackUrl);
  if (error || error_code) console.error('[auth/callback] Supabase redirect error', { error, error_code, error_description });
  if (typeof nexus_token === 'string' && nexus_token) {
    const q = new URLSearchParams({ token: nexus_token });
    if (next !== '/') q.set('callbackUrl', next);
    redirect(`${type === 'magic' ? '/magic-link' : '/reset-password'}?${q}`);
  }
  return (
    <AuthLayout title="Account verification" description="Confirming the link from your email.">
      <RecoveryLanding kind={type === 'magic' || type === 'magiclink' ? 'magic' : 'reset'} callbackUrl={next} required />
    </AuthLayout>
  );
}

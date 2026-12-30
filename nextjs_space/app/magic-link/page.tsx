import { AuthLayout } from '@/components/layouts/auth-layout';
import { MagicLinkRequestForm, MagicLinkSignIn } from '@/components/auth/recovery-forms';
import { safeCallback } from '@/lib/entry-gate';

export const dynamic = 'force-dynamic';

export default async function MagicLinkPage({ searchParams }: { searchParams: Promise<{ token?: string; callbackUrl?: string }> }) {
  const params = await searchParams;
  const { token } = params;
  const callbackUrl = safeCallback(params.callbackUrl);
  if (typeof token === 'string' && token) {
    return (
      <AuthLayout title="Signing you in" description="Hang tight while we verify your link.">
        <MagicLinkSignIn token={token} callbackUrl={callbackUrl} />
      </AuthLayout>
    );
  }
  return (
    <AuthLayout title="Sign in with a magic link" description="We'll email you a one-time link — no password needed.">
      <MagicLinkRequestForm callbackUrl={callbackUrl} />
    </AuthLayout>
  );
}

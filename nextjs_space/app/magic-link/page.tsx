import { AuthLayout } from '@/components/layouts/auth-layout';
import { EmailRequestForm, MagicLinkSignIn } from '@/components/auth/recovery-forms';
import { RecoveryLanding } from '@/components/auth/recovery-link';
import { safeCallback } from '@/lib/entry-gate';
import { isSupabaseVerifyType } from '@/lib/recovery-shared';

export const dynamic = 'force-dynamic';

export default async function MagicLinkPage({ searchParams }: { searchParams: Promise<{ token?: string; type?: string; callbackUrl?: string }> }) {
  const params = await searchParams;
  const { token } = params;
  const callbackUrl = safeCallback(params.callbackUrl);
  if (typeof token === 'string' && token && !isSupabaseVerifyType(params.type)) {
    return (
      <AuthLayout title="Signing you in" description="Hang tight while we verify your link.">
        <MagicLinkSignIn token={token} callbackUrl={callbackUrl} />
      </AuthLayout>
    );
  }
  return (
    <AuthLayout title="Sign in with a magic link" description="We'll email you a one-time link — no password needed.">
      <RecoveryLanding kind="magic" callbackUrl={callbackUrl}>
        <EmailRequestForm kind="magic" callbackUrl={callbackUrl} />
      </RecoveryLanding>
    </AuthLayout>
  );
}

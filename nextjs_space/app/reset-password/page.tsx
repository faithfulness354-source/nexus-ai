import { AuthLayout } from '@/components/layouts/auth-layout';
import { ResetPasswordForm } from '@/components/auth/recovery-forms';
import { RecoveryLanding } from '@/components/auth/recovery-link';
import { safeCallback } from '@/lib/entry-gate';

export const dynamic = 'force-dynamic';

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string; callbackUrl?: string }> }) {
  const { token, callbackUrl } = await searchParams;
  const next = safeCallback(callbackUrl);
  return (
    <AuthLayout title="Choose a new password" description="Pick a password with at least 8 characters.">
      {token ? (
        <ResetPasswordForm token={token} callbackUrl={next} />
      ) : (
        <RecoveryLanding kind="reset" callbackUrl={next}>
          <ResetPasswordForm token="" callbackUrl={next} />
        </RecoveryLanding>
      )}
    </AuthLayout>
  );
}

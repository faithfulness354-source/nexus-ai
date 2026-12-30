import { AuthLayout } from '@/components/layouts/auth-layout';
import { ResetPasswordForm } from '@/components/auth/recovery-forms';
import { RecoveryLanding } from '@/components/auth/recovery-link';
import { safeCallback } from '@/lib/entry-gate';
import { isSupabaseVerifyType } from '@/lib/recovery-shared';

export const dynamic = 'force-dynamic';
export const metadata = { referrer: 'no-referrer' };

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string; type?: string; callbackUrl?: string }> }) {
  const { token, type, callbackUrl } = await searchParams;
  const next = safeCallback(callbackUrl);
  // A `token` with a Supabase `type` is a Supabase token hash and has to be exchanged first.
  const nexusToken = typeof token === 'string' && !isSupabaseVerifyType(type) ? token : '';
  return (
    <AuthLayout title="Choose a new password" description="Pick a password with at least 8 characters.">
      {nexusToken ? (
        <ResetPasswordForm token={nexusToken} callbackUrl={next} />
      ) : (
        <RecoveryLanding kind="reset" callbackUrl={next} />
      )}
    </AuthLayout>
  );
}

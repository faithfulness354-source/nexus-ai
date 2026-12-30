import { AuthLayout } from '@/components/layouts/auth-layout';
import { RecoveryCallback, ResetPasswordForm } from '@/components/auth/recovery-forms';
import { safeCallback } from '@/lib/entry-gate';

export const dynamic = 'force-dynamic';

type Params = { token?: string; flow?: string; code?: string; callbackUrl?: string; error?: string; error_description?: string };

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<Params> }) {
  const { token, flow, code, callbackUrl, error, error_description } = await searchParams;
  const next = safeCallback(callbackUrl);
  return (
    <AuthLayout title="Choose a new password" description="Pick a password with at least 8 characters.">
      {flow ? (
        <RecoveryCallback kind="reset" flow={flow} code={code ?? ''} callbackUrl={next} linkError={error_description || error} />
      ) : (
        <ResetPasswordForm token={token ?? ''} callbackUrl={next} />
      )}
    </AuthLayout>
  );
}

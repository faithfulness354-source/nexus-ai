import { AuthLayout } from '@/components/layouts/auth-layout';
import { EmailRequestForm, MagicLinkSignIn, RecoveryCallback } from '@/components/auth/recovery-forms';
import { safeCallback } from '@/lib/entry-gate';

export const dynamic = 'force-dynamic';

type Params = { token?: string; flow?: string; code?: string; callbackUrl?: string; error?: string; error_description?: string };

export default async function MagicLinkPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const { token, flow, code, error, error_description } = params;
  const callbackUrl = safeCallback(params.callbackUrl);
  if (token || flow) {
    return (
      <AuthLayout title="Signing you in" description="Hang tight while we verify your link.">
        {token ? (
          <MagicLinkSignIn token={token} callbackUrl={callbackUrl} />
        ) : (
          <RecoveryCallback kind="magic" flow={flow ?? ''} code={code ?? ''} callbackUrl={callbackUrl} linkError={error_description || error} />
        )}
      </AuthLayout>
    );
  }
  return (
    <AuthLayout title="Sign in with a magic link" description="We'll email you a one-time link — no password needed.">
      <EmailRequestForm kind="magic" callbackUrl={callbackUrl} />
    </AuthLayout>
  );
}

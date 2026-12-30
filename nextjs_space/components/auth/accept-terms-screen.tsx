'use client';

import { signOut } from 'next-auth/react';
import { Button } from '@/components/ui/button';
import { AuthLayout } from '@/components/layouts/auth-layout';
import { TermsOfServiceModal } from '@/components/TermsOfServiceModal';

export function AcceptTermsScreen({ target, missingAccount }: { target: string; missingAccount: boolean }) {
  const leave = () => void signOut({ redirectTo: '/login' });

  if (missingAccount) {
    return (
      <AuthLayout title="Session expired" description="We couldn't find the account for this session. Sign in again to continue.">
        <Button className="w-full" onClick={leave}>Back to sign in</Button>
      </AuthLayout>
    );
  }

  // Full navigation so proxy.ts re-checks acceptance before rendering the app.
  return <TermsOfServiceModal onAccepted={() => window.location.replace(target)} onDecline={leave} />;
}

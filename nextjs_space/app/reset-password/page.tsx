import { AuthLayout } from '@/components/layouts/auth-layout';
import { ResetPasswordInline } from '@/components/auth/reset-password-inline';
import { safeCallback } from '@/lib/entry-gate';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Reset password · NexusAI', referrer: 'no-referrer' };

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ callbackUrl?: string }> }) {
  const { callbackUrl } = await searchParams;
  return (
    <AuthLayout title="Reset your password" description="We'll email you a 6-digit code. Enter it below with your new password.">
      <ResetPasswordInline target={safeCallback(callbackUrl)} />
    </AuthLayout>
  );
}

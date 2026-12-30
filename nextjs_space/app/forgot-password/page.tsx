import { AuthLayout } from '@/components/layouts/auth-layout';
import { ResetPasswordInline } from '@/components/auth/reset-password-inline';
import { safeCallback } from '@/lib/entry-gate';

export const metadata = { title: 'Forgot password · NexusAI' };

export default async function ForgotPasswordPage({ searchParams }: { searchParams: Promise<{ callbackUrl?: string }> }) {
  const { callbackUrl } = await searchParams;
  return (
    <AuthLayout title="Forgot your password?" description="We'll email you a 6-digit code. Enter it below with your new password.">
      <ResetPasswordInline target={safeCallback(callbackUrl)} />
    </AuthLayout>
  );
}

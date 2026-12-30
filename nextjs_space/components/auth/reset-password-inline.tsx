'use client';

import { useState } from 'react';
import { signIn } from 'next-auth/react';
import { toast } from 'sonner';
import { ArrowLeft, KeyRound, MailCheck } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { authErrorMessage, postAuth } from '@/lib/auth-client';

const post = (body: Record<string, string>) => postAuth('/api/account/quick-reset', body, 'Password reset failed');
/** Inline "Reset Password" view of the Sign In form: email + new password + confirm, then the emailed code. */
export function ResetPasswordInline({ initialEmail, target, onBack }: { initialEmail: string; target: string; onBack: () => void }) {
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [linkSent, setLinkSent] = useState(false);
  const [previewCode, setPreviewCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function sendCode() {
    const data = await post({ step: 'request', email, callbackUrl: target });
    if (data?.mode === 'link') {
      setLinkSent(true);
      return;
    }
    setCodeSent(true);
    if (data?.previewCode) {
      setPreviewCode(String(data.previewCode));
      setCode(String(data.previewCode));
      toast.success('Email is not set up on this server. Your reset code is shown below.');
      return;
    }
    setPreviewCode('');
    toast.success('Reset code sent — check your inbox.');
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (password.length < 8) return setError('Password must be at least 8 characters.');
    if (password !== confirm) return setError('Passwords do not match.');
    setLoading(true);
    try {
      if (!codeSent) {
        await sendCode();
        setLoading(false);
        return;
      }
      const data = await post({ step: 'confirm', email, code, password });
      const result = await signIn('credentials', { email: email.trim().toLowerCase(), password, redirect: false }).catch(() => null);
      if (!result || result.error) throw new Error(`Password updated, but sign-in failed${result?.error ? ` (${result.error})` : ''}. Please sign in manually.`);
      toast.success(data?.admin ? 'Password updated — welcome back, Creator Admin.' : 'Password updated — you are signed in.');
      window.location.href = target;
    } catch (err: any) {
      console.error('Password reset failed:', err);
      setError(authErrorMessage(err, 'Password reset failed'));
      setLoading(false);
    }
  }

  async function resend() {
    setError('');
    try {
      await sendCode();
    } catch (err: any) {
      console.error('Resend code failed:', err);
      setError(authErrorMessage(err, 'Could not resend the code'));
    }
  }

  if (linkSent) {
    return (
      <div className="space-y-4 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-primary/15 text-primary">
          <MailCheck className="h-6 w-6" />
        </div>
        <p className="text-sm text-muted-foreground">
          If an account exists for <span className="font-medium text-foreground">{email}</span>, we&apos;ve emailed a reset link. Open it to finish choosing your new password.
        </p>
        <button type="button" onClick={onBack} className="flex w-full items-center justify-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" />Back to Sign In
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="flex items-center gap-2">
        <KeyRound className="h-5 w-5 text-primary" />
        <h2 className="text-base font-semibold">Reset Password</h2>
      </div>
      <p className="text-sm text-muted-foreground">
        Choose a new password. Your old password is not needed — we&apos;ll email a one-time code to confirm it&apos;s you.
      </p>
      <div className="space-y-1.5">
        <Label htmlFor="reset-email">Email</Label>
        <Input id="reset-email" type="email" required disabled={codeSent} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="reset-new">New Password</Label>
        <Input id="reset-new" type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="At least 8 characters" autoComplete="new-password" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="reset-confirm">Confirm New Password</Label>
        <Input id="reset-confirm" type="password" required minLength={8} value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="Repeat the new password" autoComplete="new-password" />
      </div>
      {codeSent && (
        <div className="space-y-1.5">
          <Label htmlFor="reset-code" className="flex items-center gap-1.5"><MailCheck className="h-4 w-4 text-primary" />Code from your email</Label>
          <Input
            id="reset-code"
            required
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="8-character code"
            autoComplete="one-time-code"
            className="font-mono tracking-[0.3em] uppercase"
          />
          <p className="text-xs text-muted-foreground">
            Sent to {email} if the account exists. Valid for 15 minutes.{' '}
            <button type="button" onClick={resend} className="font-medium text-primary hover:underline">Resend</button>
          </p>
        </div>
      )}
      {error && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">{error}</p>}
      <Button type="submit" className="w-full" loading={loading}>
        {codeSent ? 'Reset Password & Sign In' : 'Send Reset Code'}
      </Button>
      <button type="button" onClick={onBack} className="flex w-full items-center justify-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" />Back to Sign In
      </button>
    </form>
  );
}

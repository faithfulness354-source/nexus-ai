'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { signIn } from 'next-auth/react';
import { toast } from 'sonner';
import { ArrowLeft, KeyRound } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { safeCallback } from '@/lib/entry-gate';
import { authErrorMessage, postAuth } from '@/lib/auth-client';
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, RESET_CODE_LENGTH, RESET_CODE_TTL_MINUTES, RESET_RESEND_SECONDS, isResetCode, normalizeEmail } from '@/lib/recovery-shared';

type Props = { initialEmail?: string; target?: string; onBack?: () => void };

/** Password reset with an emailed six-digit code. Used inside the Sign In form and on /forgot-password. */
export function ResetPasswordInline({ initialEmail = '', target, onBack }: Props) {
  const [email, setEmail] = useState(initialEmail);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [sentTo, setSentTo] = useState('');
  const [previewCode, setPreviewCode] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [signInError, setSignInError] = useState('');
  const emailRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const address = normalizeEmail(email);
  const waiting = cooldown > 0 && sentTo === address;

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  async function sendCode() {
    if (sending || waiting || !emailRef.current?.reportValidity()) return;
    setError('');
    setSending(true);
    try {
      const data = await postAuth<{ resendInSeconds?: number; previewCode?: string }>('/api/auth/request-reset', { email: address }, 'Could not send the reset code');
      setSentTo(address);
      setCooldown(data.resendInSeconds ?? RESET_RESEND_SECONDS);
      setPreviewCode(data.previewCode ?? '');
      setCode('');
      codeRef.current?.focus();
    } catch (err) {
      console.error('Reset code request failed:', err);
      setError(authErrorMessage(err, 'Could not send the reset code'));
    } finally {
      setSending(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setError('');
    if (!code && sentTo !== address) return setError('Select "Send code" to get a code by email, then enter it here.');
    if (!isResetCode(code)) return setError(`Enter the ${RESET_CODE_LENGTH}-digit code from your email.`);
    if (password.length < MIN_PASSWORD_LENGTH) return setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
    if (password !== confirm) return setError('Passwords do not match.');
    setSaving(true);
    try {
      const data = await postAuth<{ email: string; admin?: boolean }>('/api/auth/verify-reset', { email: address, code, password }, 'Could not reset the password');
      let reason = 'no response from the server';
      const result = await signIn('credentials', { email: normalizeEmail(data.email), password, redirect: false }).catch((err) => {
        reason = authErrorMessage(err, reason);
        return null;
      });
      if (!result || result.error) {
        setSignInError(`Your password was updated, but automatic sign-in failed (${result?.error || reason}).`);
        return;
      }
      toast.success(data.admin ? 'Password updated — welcome back, Creator Admin.' : 'Password updated — you are signed in.');
      window.location.href = safeCallback(target);
    } catch (err) {
      console.error('Password reset failed:', err);
      setError(authErrorMessage(err, 'Could not reset the password'));
      setSaving(false);
    }
  }

  const back = onBack ? (
    <button type="button" onClick={onBack} className="flex w-full items-center justify-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeft className="h-4 w-4" />Back to Sign In
    </button>
  ) : (
    <Link href="/login" className="flex w-full items-center justify-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeft className="h-4 w-4" />Back to Sign In
    </Link>
  );

  if (signInError) {
    return (
      <div className="space-y-4">
        <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">{signInError} Sign in with your new password.</p>
        {back}
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {onBack && (
        <>
          <div className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-primary" />
            <h2 className="text-base font-semibold">Reset Password</h2>
          </div>
          <p className="text-sm text-muted-foreground">We&apos;ll email you a {RESET_CODE_LENGTH}-digit code. Enter it below with your new password.</p>
        </>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="reset-email">Email</Label>
        <div className="flex gap-2">
          <Input ref={emailRef} id="reset-email" name="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !code) { e.preventDefault(); void sendCode(); } }} placeholder="you@example.com" autoComplete="email" className="min-w-0 flex-1" />
          <Button type="button" variant="outline" onClick={sendCode} loading={sending} disabled={waiting} className="shrink-0">
            {waiting ? `Resend in ${cooldown}s` : sentTo && sentTo === address ? 'Resend code' : 'Send code'}
          </Button>
        </div>
        {sentTo && sentTo === address && (
          <p className="text-xs text-muted-foreground" role="status">
            If an account exists for {sentTo}, a code is on its way. It expires in {RESET_CODE_TTL_MINUTES} minutes. Check your spam folder too.
            {previewCode && <> Development code: <span className="font-mono text-foreground">{previewCode}</span></>}
          </p>
        )}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="reset-code">{RESET_CODE_LENGTH}-digit code</Label>
        <Input
          ref={codeRef}
          id="reset-code"
          name="code"
          inputMode="numeric"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, RESET_CODE_LENGTH))}
          placeholder="000000"
          autoComplete="one-time-code"
          className="text-center font-mono text-lg tracking-[0.4em]"
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="reset-new">New password</Label>
        <Input id="reset-new" name="password" type="password" maxLength={MAX_PASSWORD_LENGTH} value={password} onChange={(e) => setPassword(e.target.value)} placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`} autoComplete="new-password" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="reset-confirm">Confirm new password</Label>
        <Input id="reset-confirm" name="confirm" type="password" maxLength={MAX_PASSWORD_LENGTH} value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="Repeat the new password" autoComplete="new-password" />
      </div>
      {error && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">{error}</p>}
      <Button type="submit" className="w-full" loading={saving}>Reset Password &amp; Sign In</Button>
      {back}
    </form>
  );
}

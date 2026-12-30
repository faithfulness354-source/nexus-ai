'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { signIn } from 'next-auth/react';
import { MailCheck, Wand2 } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { safeCallback } from '@/lib/entry-gate';
import { authErrorMessage, postAuth } from '@/lib/auth-client';
import { normalizeEmail } from '@/lib/recovery-shared';

/** Request form for a one-time sign-in link. */
export function MagicLinkRequestForm({ callbackUrl }: { callbackUrl?: string }) {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await postAuth('/api/account/magic-link', { email: normalizeEmail(email), callbackUrl: safeCallback(callbackUrl) }, 'Could not send the email');
      setSent(true);
    } catch (err: any) {
      console.error('Magic link request failed:', err);
      setError(authErrorMessage(err, 'Could not send the email'));
    } finally {
      setLoading(false);
    }
  }

  if (sent) {
    return (
      <div className="space-y-4 text-center">
        <div className="mx-auto h-12 w-12 rounded-full bg-primary/15 text-primary flex items-center justify-center">
          <MailCheck className="h-6 w-6" />
        </div>
        <p className="text-sm text-muted-foreground">
          If an account exists for <span className="font-medium text-foreground">{normalizeEmail(email)}</span>, we&apos;ve sent a one-time sign-in link (valid for 15 minutes). Check your inbox (and spam folder).
        </p>
        <Link href="/login" className="inline-block text-sm font-medium text-primary hover:underline">Back to sign in</Link>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="recovery-email">Email</Label>
        <Input id="recovery-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" />
      </div>
      {error && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">{error}</p>}
      <Button type="submit" className="w-full" loading={loading}>
        <Wand2 className="h-4 w-4 mr-2" />Email me a sign-in link
      </Button>
      <p className="text-center text-sm text-muted-foreground">
        <Link href="/forgot-password" className="font-medium text-primary hover:underline">Reset your password instead</Link>
        {' · '}
        <Link href="/login" className="hover:underline">Back to sign in</Link>
      </p>
    </form>
  );
}

/** Lands from the emailed link and signs the user in with the one-time token. */
export function MagicLinkSignIn({ token, callbackUrl }: { token: string; callbackUrl?: string }) {
  const [error, setError] = useState('');
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    signIn('magic-link', { token, redirect: false })
      .then((result) => {
        if (result?.error && result.error !== 'CredentialsSignin') throw new Error(`Sign-in failed (${result.error}). Request a new link or try again shortly.`);
        if (!result) throw new Error('The sign-in service did not respond. Try again shortly.');
        if (result.error) throw new Error(`This sign-in link is invalid or has expired (${result.code || result.error}).`);
        window.location.href = safeCallback(callbackUrl);
      })
      .catch((err: any) => {
        console.error('Magic link sign-in failed:', err);
        setError(authErrorMessage(err, 'Sign-in failed'));
      });
  }, [token, callbackUrl]);

  if (!error) return <p className="text-center text-sm text-muted-foreground">Signing you in…</p>;
  return (
    <div className="space-y-3 text-center">
      <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>
      <Link href="/magic-link" className="text-sm font-medium text-primary hover:underline">Send a new link</Link>
    </div>
  );
}

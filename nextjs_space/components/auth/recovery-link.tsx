'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { signIn } from 'next-auth/react';
import { toast } from 'sonner';
import { MailCheck } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { safeCallback } from '@/lib/entry-gate';
import { authErrorMessage, postAuth } from '@/lib/auth-client';
import { hasRecoveryProof, normalizeEmail, parseRecoveryInput, strayRecoveryTarget, type RecoveryProof } from '@/lib/recovery-shared';

type Exchanged = { purpose: 'reset' | 'magic'; token: string };

const exchange = (body: Record<string, string>) =>
  postAuth<Exchanged>('/api/account/reset-password/callback', body, 'Could not verify this link');

/** PKCE verifier kept by supabase-js in localStorage, when this browser started that flow. */
function storedVerifier(): string {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i) ?? '';
      if (/^sb-.+-auth-token-code-verifier$/.test(key)) {
        const raw = localStorage.getItem(key) ?? '';
        return (raw.startsWith('"') ? String(JSON.parse(raw)) : raw).split('/')[0];
      }
    }
  } catch { /* storage unavailable */ }
  return '';
}

async function finish({ purpose, token }: Exchanged, callbackUrl?: string, password?: string) {
  const target = safeCallback(callbackUrl);
  if (purpose === 'magic') {
    const result = await signIn('magic-link', { token, redirect: false });
    if (!result || result.error) throw new Error(`Sign-in failed${result?.error ? ` (${result.code || result.error})` : ': no response from the server'}. Request a new link.`);
    window.location.href = target;
    return;
  }
  if (!password) {
    const q = new URLSearchParams({ token });
    if (target !== '/') q.set('callbackUrl', target);
    window.location.replace(`/reset-password?${q}`);
    return;
  }
  const data = await postAuth('/api/account/reset-password', { token, password }, 'Could not reset password');
  const result = await signIn('credentials', { email: normalizeEmail(data.email), password, redirect: false }).catch(() => null);
  if (result && !result.error) toast.success('Password updated. You are signed in.');
  else toast.error(`Password updated, but sign-in failed${result?.error ? ` (${result.error})` : ''}.`);
  window.location.href = result && !result.error ? target : '/login';
}

/** Shown after a Supabase recovery email. The link can be pasted here to finish. */
export function RecoveryLinkSent({ email, callbackUrl, password, children }: { email: string; callbackUrl?: string; password?: string; children?: React.ReactNode }) {
  const [link, setLink] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    const proof = parseRecoveryInput(link);
    if (proof.error) return setError(`Supabase: ${proof.error}`);
    if (!hasRecoveryProof(proof)) return setError('Paste the full link from your email.');
    setLoading(true);
    try {
      await finish(await exchange({ link, email: normalizeEmail(email), codeVerifier: proof.code ? storedVerifier() : '' }), callbackUrl, password);
    } catch (err) {
      setError(authErrorMessage(err, 'Could not verify this link'));
      setLoading(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="space-y-3 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-primary/15 text-primary">
          <MailCheck className="h-6 w-6" />
        </div>
        <p className="text-sm text-muted-foreground">
          If an account exists for <span className="font-medium text-foreground">{normalizeEmail(email)}</span>, we&apos;ve emailed a link. Check your inbox and spam folder.
        </p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="recovery-link">Link from your email</Label>
        <Input id="recovery-link" required value={link} onChange={(e) => setLink(e.target.value)} placeholder="Paste the link here" autoComplete="off" />
        <p className="text-xs text-muted-foreground">
          Copy the link in the email and paste it here. If you already opened it and the page didn&apos;t load, paste the address from that page instead.
        </p>
      </div>
      {error && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">{error}</p>}
      <Button type="submit" className="w-full" loading={loading}>{password ? 'Reset Password & Sign In' : 'Continue'}</Button>
      {children}
    </form>
  );
}

function landingProof(): RecoveryProof | null {
  const proof = parseRecoveryInput(window.location.href);
  return proof.error || hasRecoveryProof(proof) ? proof : null;
}

/** Forwards a Supabase recovery redirect that landed on another page, such as / or /login. */
export function RecoveryRedirect() {
  const pathname = usePathname();
  useEffect(() => {
    const target = strayRecoveryTarget(pathname, window.location.search, window.location.hash);
    if (target) window.location.replace(target);
  }, [pathname]);
  return null;
}

/** Completes a Supabase recovery redirect carrying a code, token_hash, or hash fragment. */
export function RecoveryLanding({ kind, callbackUrl, required, children }: { kind: 'reset' | 'magic'; callbackUrl?: string; required?: boolean; children?: React.ReactNode }) {
  const [working, setWorking] = useState(!!required);
  const [error, setError] = useState('');
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const proof = landingProof();
    if (proof) window.history.replaceState(null, '', window.location.pathname);
    void (async () => {
      if (!proof) {
        if (required) setError('This link is missing its verification code. Open the full link from your email or request a new one.');
        return;
      }
      if (proof.error) return setError(`Supabase: ${proof.error}`);
      setWorking(true);
      try {
        await finish(await exchange({
          accessToken: proof.accessToken ?? '',
          tokenHash: proof.tokenHash ?? '',
          code: proof.code ?? '',
          codeVerifier: proof.code ? storedVerifier() : '',
          type: proof.type ?? '',
        }), callbackUrl);
      } catch (err) {
        setError(authErrorMessage(err, 'Could not verify this link'));
      }
    })();
  }, [callbackUrl, required]);

  if (error) {
    return (
      <div className="space-y-3 text-center">
        <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">{error}</p>
        <Link href={kind === 'reset' ? '/forgot-password' : '/magic-link'} className="text-sm font-medium text-primary hover:underline">Request a new link</Link>
      </div>
    );
  }
  if (working) return <p className="text-center text-sm text-muted-foreground">Checking your link…</p>;
  return <>{children}</>;
}

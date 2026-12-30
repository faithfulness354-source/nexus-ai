'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { TermsOfServiceModal } from '@/components/TermsOfServiceModal';
import { isPublicPage, withCallback } from '@/lib/entry-gate';
import { clearGuestState } from '@/lib/guest-state';

/**
 * Client backstop for the entry gate in proxy.ts. Clears leftover guest identity when
 * signed out and keeps app pages hidden unless a signed-in account accepted the Terms.
 */
export function TermsOfServiceGate({ children }: { children: React.ReactNode }) {
  const { status } = useSession();
  const pathname = usePathname() ?? '/';
  const [acceptedTerms, setAcceptedTerms] = useState<boolean | null>(null);
  const [statusSeen, setStatusSeen] = useState(status);
  if (statusSeen !== status) {
    setStatusSeen(status);
    setAcceptedTerms(null);
  }
  const open = isPublicPage(pathname);
  const signedOut = status === 'unauthenticated';

  useEffect(() => {
    if (!signedOut) return;
    clearGuestState();
    if (!open) window.location.replace(withCallback('/login', `${pathname}${window.location.search}`));
  }, [signedOut, open, pathname]);

  useEffect(() => {
    if (status !== 'authenticated') return;
    let cancel = false;
    void (async () => {
      try {
        const response = await fetch('/api/account/tos', { cache: 'no-store', credentials: 'include' });
        const body = await response.json().catch(() => null) as { accepted?: boolean } | null;
        if (cancel) return;
        if (!response.ok || !body) {
          setAcceptedTerms(null);
          return;
        }
        setAcceptedTerms(Boolean(body.accepted));
      } catch {
        if (!cancel) setAcceptedTerms(null);
      }
    })();
    return () => {
      cancel = true;
    };
  }, [status]);

  if (signedOut && !open) return null;

  const locked = status === 'authenticated' && acceptedTerms === false && !open;

  return (
    <>
      <div key={locked ? 'tos-locked' : 'tos-open'} className={locked ? 'pointer-events-none select-none' : undefined} inert={locked ? true : undefined}>
        {children}
      </div>
      {locked ? <TermsOfServiceModal onAccepted={() => setAcceptedTerms(true)} /> : null}
    </>
  );
}

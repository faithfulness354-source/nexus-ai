import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { safeCallback, withCallback } from '@/lib/entry-gate';
import { AcceptTermsScreen } from '@/components/auth/accept-terms-screen';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Accept the Terms · NexusAI' };

/** proxy.ts sends signed-in accounts here until they accept the 18+ Terms of Service. */
export default async function AcceptTermsPage({ searchParams }: { searchParams: Promise<{ callbackUrl?: string }> }) {
  const target = safeCallback((await searchParams).callbackUrl);
  const id = (await auth())?.user?.id;
  if (!id) redirect(withCallback('/login', target));

  const user = await prisma.user.findUnique({ where: { id }, select: { termsAcceptedAt: true } });
  if (user?.termsAcceptedAt) redirect(target);
  return <AcceptTermsScreen target={target} missingAccount={!user} />;
}

export const dynamic = 'force-dynamic';
import { handleRequestReset } from '@/lib/password-reset';

/** Older alias of /api/auth/request-reset, kept for clients that still call it. */
export async function POST(request: Request) {
  return handleRequestReset(request, 'POST /api/account/forgot-password');
}

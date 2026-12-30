export const dynamic = 'force-dynamic';
import { handleRequestReset } from '@/lib/password-reset';

/** POST { email } emails a six-digit reset code. Same reply whether or not the account exists. */
export async function POST(request: Request) {
  return handleRequestReset(request, 'POST /api/auth/request-reset');
}

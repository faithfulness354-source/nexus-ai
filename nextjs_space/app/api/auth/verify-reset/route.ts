export const dynamic = 'force-dynamic';
import { handleVerifyReset } from '@/lib/password-reset';

/** POST { email, code, password } checks the reset code, sets the new password, and voids the code. */
export async function POST(request: Request) {
  return handleVerifyReset(request, 'POST /api/auth/verify-reset');
}

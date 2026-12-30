/**
 * Additive repair for User columns that prisma/schema.prisma expects but older
 * databases lack. One statement per call: prepared statements reject several at once.
 */
export const USER_COLUMN_STATEMENTS = [
  `ALTER TABLE nexus."User" ADD COLUMN IF NOT EXISTS "subscribeStarId" text`,
  `ALTER TABLE nexus."User" ADD COLUMN IF NOT EXISTS "subscribeStarUsername" text`,
  `ALTER TABLE nexus."User" ADD COLUMN IF NOT EXISTS "subscribeStarPaidUntil" timestamp(3)`,
  `ALTER TABLE nexus."User" ADD COLUMN IF NOT EXISTS "subscribeStarTierId" text`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "User_subscribeStarId_key" ON nexus."User" ("subscribeStarId")`,
];

/** True when Prisma reports a missing SubscribeStar column on the User table. */
export function isMissingUserColumn(error: unknown): boolean {
  const err = error as { code?: string; message?: string; meta?: { column?: unknown } } | null;
  if (err?.code !== 'P2022') return false;
  return /subscribeStar/i.test(`${String(err.meta?.column ?? '')} ${err.message ?? ''}`);
}

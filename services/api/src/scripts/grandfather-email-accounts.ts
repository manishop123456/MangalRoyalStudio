/**
 * One-off: email + password accounts created while email verification was off are grandfathered, so switching
 * email on later never locks them out (owner decision 2026-12-11). New sign-ups after email is enabled still verify.
 *
 *   node dist/scripts/grandfather-email-accounts.js            (dry run: counts only)
 *   node dist/scripts/grandfather-email-accounts.js --apply    (one transaction + AuditLog row)
 *
 * Refuses to run while email verification IS configured: then an unverified account may be a pending sign-up
 * that must still verify. Only sets Customer.emailGrandfatheredAt; emailVerified stays false (not email-proven).
 * Prints counts only, never customer emails.
 */
import { PrismaClient } from '@prisma/client';
import { isEmailVerificationConfigured } from '../services/customer-email-verification.js';

const ACTOR = 'ops@mangalroyalstudio.com';

async function main() {
  const apply = process.argv.includes('--apply');
  if (isEmailVerificationConfigured()) {
    throw new Error('ABORT: email verification is configured; unverified accounts may be pending sign-ups. Nothing written.');
  }
  const prisma = new PrismaClient();
  try {
    const where = { emailVerified: false, emailGrandfatheredAt: null, passwordHash: { not: null } } as const;
    const ids = (await prisma.customer.findMany({ where, select: { id: true } })).map((c) => c.id);
    if (!apply) {
      console.log(JSON.stringify({ applied: false, dryRun: true, accounts: ids.length }));
      return;
    }
    const now = new Date();
    const updated = await prisma.$transaction(async (tx) => {
      const res = await tx.customer.updateMany({ where: { id: { in: ids }, ...where }, data: { emailGrandfatheredAt: now } });
      await tx.auditLog.create({
        data: {
          actorEmail: ACTOR,
          actorRole: 'SYSTEM',
          action: 'CUSTOMERS_EMAIL_GRANDFATHERED',
          entityType: 'Customer',
          entityId: 'email-signups-while-email-off',
          summary: `${res.count} email sign-ups made while email verification was off marked grandfathered (they keep signing in when email is switched on).`,
          afterData: { customerIds: ids, at: now.toISOString() },
        },
      });
      return res.count;
    });
    console.log(JSON.stringify({ applied: true, accounts: updated }));
  } finally {
    await prisma.$disconnect();
  }
}

const invokedDirectly = process.argv[1] && /grandfather-email-accounts\.(ts|js)$/.test(process.argv[1]);
if (invokedDirectly) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}

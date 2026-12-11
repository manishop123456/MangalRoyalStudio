-- Email + password sign-ups made while email verification was off keep signing in after it is switched on.
ALTER TABLE "Customer" ADD COLUMN "emailGrandfatheredAt" TIMESTAMP(3);

-- Google sign-in (additive)
ALTER TABLE "Customer" ADD COLUMN "googleSubject" TEXT,
ADD COLUMN "googleLinkedAt" TIMESTAMP(3),
ADD COLUMN "signUpMethod" TEXT;

CREATE UNIQUE INDEX "Customer_googleSubject_key" ON "Customer"("googleSubject");

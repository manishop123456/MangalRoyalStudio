-- AlterTable
ALTER TABLE "ProductMetadata" ADD COLUMN     "pricingSpecSku" TEXT;

-- CreateTable
CREATE TABLE "ProductPricingSpec" (
    "id" TEXT NOT NULL,
    "sourceFile" TEXT NOT NULL,
    "sourceSheet" TEXT NOT NULL,
    "sourceRow" INTEGER NOT NULL,
    "serialNumber" TEXT,
    "skuTag" TEXT,
    "productTag" TEXT,
    "title" TEXT,
    "handle" TEXT,
    "category" TEXT,
    "metalType" TEXT,
    "metalPurity" TEXT,
    "metalColor" TEXT,
    "ringSize" TEXT,
    "grossWeightG" DECIMAL(10,3),
    "netWeightG" DECIMAL(10,3),
    "diamondTotalCarat" DECIMAL(10,3),
    "makingChargeMode" TEXT,
    "makingChargeValue" DECIMAL(14,2),
    "wastageMode" TEXT,
    "wastagePercent" DECIMAL(10,3),
    "certificationFeeInr" DECIMAL(14,2),
    "diamond1Shape" TEXT,
    "diamond1Quality" TEXT,
    "diamond1Sieve" TEXT,
    "diamond1Pieces" INTEGER,
    "diamond1Carat" DECIMAL(10,3),
    "diamond2Shape" TEXT,
    "diamond2Quality" TEXT,
    "diamond2Sieve" TEXT,
    "diamond2Pieces" INTEGER,
    "diamond2Carat" DECIMAL(10,3),
    "diamond3Shape" TEXT,
    "diamond3Pieces" INTEGER,
    "diamond3Carat" DECIMAL(10,3),
    "diamond4Shape" TEXT,
    "diamond4Pieces" INTEGER,
    "diamond4Carat" DECIMAL(10,3),
    "diamond5Shape" TEXT,
    "diamond5Pieces" INTEGER,
    "diamond5Carat" DECIMAL(10,3),
    "hallmarked" BOOLEAN,
    "stockQty" INTEGER,
    "sourceImageUrl" TEXT,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductPricingSpec_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProductPricingSpec_skuTag_idx" ON "ProductPricingSpec"("skuTag");

-- CreateIndex
CREATE UNIQUE INDEX "ProductPricingSpec_sourceFile_sourceSheet_sourceRow_key" ON "ProductPricingSpec"("sourceFile", "sourceSheet", "sourceRow");


-- Product -> exact workbook row link (the workbook repeats some SKUs, so a SKU string alone is ambiguous).
ALTER TABLE "ProductMetadata" ADD COLUMN "pricingSpecId" TEXT;

-- Explicit verification flag. Existing rows were treated as verified (the flag used to be derived from the row
-- existing), so they keep that behaviour; new rows start unverified.
ALTER TABLE "JewellerySpecification" ADD COLUMN "specificationVerified" BOOLEAN NOT NULL DEFAULT false;
UPDATE "JewellerySpecification" SET "specificationVerified" = true;

-- A colour the source data does not state is stored as NULL instead of a default.
ALTER TABLE "JewellerySpecification" ALTER COLUMN "metalColor" DROP NOT NULL;

-- AI designer: "Request this design" enquiries (additive).
CREATE TABLE "CustomDesignRequest" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "imageToken" TEXT NOT NULL,
    "imageFile" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "sizeOrLength" TEXT,
    "budgetText" TEXT,
    "notes" TEXT,
    "pieceType" TEXT,
    "source" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "options" JSONB NOT NULL,
    "estimate" JSONB,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CustomDesignRequest_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CustomDesignRequest_reference_key" ON "CustomDesignRequest"("reference");
CREATE UNIQUE INDEX "CustomDesignRequest_imageToken_key" ON "CustomDesignRequest"("imageToken");
CREATE INDEX "CustomDesignRequest_status_createdAt_idx" ON "CustomDesignRequest"("status", "createdAt");

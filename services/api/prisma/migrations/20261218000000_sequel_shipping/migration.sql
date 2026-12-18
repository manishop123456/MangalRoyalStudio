-- CreateTable
CREATE TABLE "SequelShipment" (
    "id" TEXT NOT NULL,
    "orderMetadataId" TEXT NOT NULL,
    "direction" TEXT NOT NULL DEFAULT 'OUTBOUND',
    "returnRequestId" TEXT,
    "environment" TEXT NOT NULL DEFAULT 'test',
    "docketNumber" TEXT,
    "brn" TEXT,
    "status" TEXT NOT NULL DEFAULT 'SCREATED',
    "pickUpDate" TEXT,
    "pickUpTime" TEXT,
    "estimatedDelivery" TIMESTAMP(3),
    "boxes" JSONB NOT NULL,
    "netWeightG" DECIMAL(10,3) NOT NULL,
    "netValueInr" DECIMAL(14,2) NOT NULL,
    "invoiceNumber" TEXT,
    "requestJson" JSONB,
    "trackingEvents" JSONB NOT NULL DEFAULT '[]',
    "lastPolledAt" TIMESTAMP(3),
    "lastPickedUpAt" TIMESTAMP(3),
    "lastNotifiedStatus" TEXT,
    "labelPdf" BYTEA,
    "labelStoredAt" TIMESTAMP(3),
    "podFile" BYTEA,
    "podContentType" TEXT,
    "podStoredAt" TIMESTAMP(3),
    "podAttempts" INTEGER NOT NULL DEFAULT 0,
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SequelShipment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReturnRequest" (
    "id" TEXT NOT NULL,
    "orderMetadataId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'RETURN',
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "reason" TEXT NOT NULL,
    "requestedBy" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReturnRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SequelApiLog" (
    "id" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "httpStatus" INTEGER,
    "ok" BOOLEAN NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "environment" TEXT NOT NULL,
    "requestJson" JSONB,
    "responseJson" JSONB,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SequelApiLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SequelShipment_docketNumber_key" ON "SequelShipment"("docketNumber");

-- CreateIndex
CREATE INDEX "SequelShipment_orderMetadataId_idx" ON "SequelShipment"("orderMetadataId");

-- CreateIndex
CREATE INDEX "SequelShipment_status_idx" ON "SequelShipment"("status");

-- CreateIndex
CREATE INDEX "ReturnRequest_orderMetadataId_idx" ON "ReturnRequest"("orderMetadataId");

-- CreateIndex
CREATE INDEX "ReturnRequest_status_idx" ON "ReturnRequest"("status");

-- CreateIndex
CREATE INDEX "SequelApiLog_createdAt_idx" ON "SequelApiLog"("createdAt");

-- CreateIndex
CREATE INDEX "SequelApiLog_endpoint_createdAt_idx" ON "SequelApiLog"("endpoint", "createdAt");

-- AddForeignKey
ALTER TABLE "SequelShipment" ADD CONSTRAINT "SequelShipment_orderMetadataId_fkey" FOREIGN KEY ("orderMetadataId") REFERENCES "OrderMetadata"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SequelShipment" ADD CONSTRAINT "SequelShipment_returnRequestId_fkey" FOREIGN KEY ("returnRequestId") REFERENCES "ReturnRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnRequest" ADD CONSTRAINT "ReturnRequest_orderMetadataId_fkey" FOREIGN KEY ("orderMetadataId") REFERENCES "OrderMetadata"("id") ON DELETE CASCADE ON UPDATE CASCADE;


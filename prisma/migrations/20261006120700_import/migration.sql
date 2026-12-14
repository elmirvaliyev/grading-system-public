-- Shared import engine: import jobs, row errors and saved column mappings.

-- Generated from prisma/schema.prisma; foreign keys to tables of earlier migrations are added here.



-- CreateTable
CREATE TABLE "ImportJob" (
    "companyId" INTEGER NOT NULL DEFAULT 1,
    "id" SERIAL NOT NULL,
    "type" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PREVIEW',
    "mode" TEXT NOT NULL DEFAULT 'SKIP',
    "allowScored" BOOLEAN NOT NULL DEFAULT false,
    "atomic" BOOLEAN NOT NULL DEFAULT false,
    "headers" TEXT NOT NULL DEFAULT '[]',
    "mapping" TEXT NOT NULL DEFAULT '{}',
    "staged" TEXT,
    "report" TEXT NOT NULL DEFAULT '[]',
    "rowsRead" INTEGER NOT NULL DEFAULT 0,
    "rowsCreated" INTEGER NOT NULL DEFAULT 0,
    "rowsUpdated" INTEGER NOT NULL DEFAULT 0,
    "rowsSkipped" INTEGER NOT NULL DEFAULT 0,
    "rowsFailed" INTEGER NOT NULL DEFAULT 0,
    "modelVersionId" INTEGER,
    "userId" INTEGER,
    "userName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMPTZ(3),

    CONSTRAINT "ImportJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportRowError" (
    "id" SERIAL NOT NULL,
    "importRunId" INTEGER NOT NULL,
    "rowNumber" INTEGER NOT NULL,
    "fieldName" TEXT NOT NULL,
    "sourceValue" TEXT NOT NULL DEFAULT '',
    "errorCode" TEXT NOT NULL,
    "errorMessage" TEXT NOT NULL,
    "level" TEXT NOT NULL DEFAULT 'error',

    CONSTRAINT "ImportRowError_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportMapping" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL DEFAULT 1,
    "importType" TEXT NOT NULL,
    "mappingJson" TEXT NOT NULL,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ImportMapping_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ImportJob_createdAt_idx" ON "ImportJob"("createdAt");

-- CreateIndex
CREATE INDEX "ImportJob_companyId_type_idx" ON "ImportJob"("companyId", "type");

-- CreateIndex
CREATE INDEX "ImportRowError_importRunId_idx" ON "ImportRowError"("importRunId");

-- CreateIndex
CREATE UNIQUE INDEX "ImportMapping_companyId_importType_key" ON "ImportMapping"("companyId", "importType");

-- AddForeignKey
ALTER TABLE "ImportJob" ADD CONSTRAINT "ImportJob_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportRowError" ADD CONSTRAINT "ImportRowError_importRunId_fkey" FOREIGN KEY ("importRunId") REFERENCES "ImportJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportMapping" ADD CONSTRAINT "ImportMapping_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

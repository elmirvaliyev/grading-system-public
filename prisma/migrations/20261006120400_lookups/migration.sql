-- Central lookup engine: lookup types and values (system and company lists).

-- Generated from prisma/schema.prisma; foreign keys to tables of earlier migrations are added here.



-- CreateTable
CREATE TABLE "LookupType" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER,
    "code" TEXT NOT NULL,
    "nameAz" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "parentTypeId" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "LookupType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LookupValue" (
    "id" SERIAL NOT NULL,
    "typeId" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "labelAz" TEXT NOT NULL,
    "labelEn" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 1,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "parentValueId" INTEGER,
    "metadataJson" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "LookupValue_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LookupType_companyId_code_key" ON "LookupType"("companyId", "code");

-- CreateIndex
CREATE INDEX "LookupValue_parentValueId_idx" ON "LookupValue"("parentValueId");

-- CreateIndex
CREATE UNIQUE INDEX "LookupValue_typeId_code_key" ON "LookupValue"("typeId", "code");

-- AddForeignKey
ALTER TABLE "LookupType" ADD CONSTRAINT "LookupType_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LookupType" ADD CONSTRAINT "LookupType_parentTypeId_fkey" FOREIGN KEY ("parentTypeId") REFERENCES "LookupType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LookupValue" ADD CONSTRAINT "LookupValue_typeId_fkey" FOREIGN KEY ("typeId") REFERENCES "LookupType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LookupValue" ADD CONSTRAINT "LookupValue_parentValueId_fkey" FOREIGN KEY ("parentValueId") REFERENCES "LookupValue"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

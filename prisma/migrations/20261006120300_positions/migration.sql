-- Position master with job families and job categories.

-- Generated from prisma/schema.prisma; foreign keys to tables of earlier migrations are added here.



-- CreateTable
CREATE TABLE "Position" (
    "companyId" INTEGER NOT NULL DEFAULT 1,
    "id" SERIAL NOT NULL,
    "pcode" TEXT NOT NULL,
    "rowNo" INTEGER,
    "title" TEXT NOT NULL,
    "titleEn" TEXT,
    "titleDetail" TEXT NOT NULL DEFAULT '',
    "categoryL1" TEXT NOT NULL DEFAULT '',
    "categoryL2" TEXT NOT NULL DEFAULT '',
    "positionCategory" TEXT NOT NULL DEFAULT '',
    "jobFamilyGroup" TEXT NOT NULL DEFAULT '',
    "jobFamily" TEXT NOT NULL DEFAULT '',
    "unit1Id" INTEGER,
    "unit2Id" INTEGER,
    "unit3Id" INTEGER,
    "headcount" INTEGER NOT NULL DEFAULT 0,
    "currentBudget" TEXT NOT NULL DEFAULT '0',
    "marketMin" TEXT,
    "marketMax" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "orgUnitId" INTEGER,
    "reportsToId" INTEGER,
    "approvedHeadcount" INTEGER,
    "validFrom" TIMESTAMPTZ(3),
    "validTo" TIMESTAMPTZ(3),
    "deletedAt" TIMESTAMPTZ(3),
    "deletedBy" TEXT,
    "jobFamilyId" INTEGER,
    "jobCategoryId" INTEGER,

    CONSTRAINT "Position_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobFamily" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL DEFAULT 1,
    "code" TEXT NOT NULL,
    "nameAz" TEXT NOT NULL,
    "nameEn" TEXT,
    "groupName" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "deletedAt" TIMESTAMPTZ(3),
    "deletedBy" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "JobFamily_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobCategory" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL DEFAULT 1,
    "code" TEXT NOT NULL,
    "nameAz" TEXT NOT NULL,
    "nameEn" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "deletedAt" TIMESTAMPTZ(3),
    "deletedBy" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "JobCategory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Position_orgUnitId_idx" ON "Position"("orgUnitId");

-- CreateIndex
CREATE INDEX "Position_companyId_active_idx" ON "Position"("companyId", "active");

-- CreateIndex
CREATE INDEX "Position_reportsToId_idx" ON "Position"("reportsToId");

-- CreateIndex
CREATE INDEX "Position_jobFamilyId_idx" ON "Position"("jobFamilyId");

-- CreateIndex
CREATE INDEX "Position_jobCategoryId_idx" ON "Position"("jobCategoryId");

-- CreateIndex
CREATE UNIQUE INDEX "Position_companyId_pcode_key" ON "Position"("companyId", "pcode");

-- CreateIndex
CREATE UNIQUE INDEX "JobFamily_companyId_code_key" ON "JobFamily"("companyId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "JobFamily_companyId_nameAz_key" ON "JobFamily"("companyId", "nameAz");

-- CreateIndex
CREATE UNIQUE INDEX "JobCategory_companyId_code_key" ON "JobCategory"("companyId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "JobCategory_companyId_nameAz_key" ON "JobCategory"("companyId", "nameAz");

-- AddForeignKey
ALTER TABLE "OrganisationalUnit" ADD CONSTRAINT "OrganisationalUnit_managerPositionId_fkey" FOREIGN KEY ("managerPositionId") REFERENCES "Position"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Position" ADD CONSTRAINT "Position_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Position" ADD CONSTRAINT "Position_unit1Id_fkey" FOREIGN KEY ("unit1Id") REFERENCES "OrganisationalUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Position" ADD CONSTRAINT "Position_unit2Id_fkey" FOREIGN KEY ("unit2Id") REFERENCES "OrganisationalUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Position" ADD CONSTRAINT "Position_unit3Id_fkey" FOREIGN KEY ("unit3Id") REFERENCES "OrganisationalUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Position" ADD CONSTRAINT "Position_orgUnitId_fkey" FOREIGN KEY ("orgUnitId") REFERENCES "OrganisationalUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Position" ADD CONSTRAINT "Position_reportsToId_fkey" FOREIGN KEY ("reportsToId") REFERENCES "Position"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Position" ADD CONSTRAINT "Position_jobFamilyId_fkey" FOREIGN KEY ("jobFamilyId") REFERENCES "JobFamily"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Position" ADD CONSTRAINT "Position_jobCategoryId_fkey" FOREIGN KEY ("jobCategoryId") REFERENCES "JobCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobFamily" ADD CONSTRAINT "JobFamily_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobCategory" ADD CONSTRAINT "JobCategory_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Organisational unit types and the self-referencing unit hierarchy; structure access of users.

-- Generated from prisma/schema.prisma; foreign keys to tables of earlier migrations are added here.



-- CreateTable
CREATE TABLE "UserStructureAccess" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "orgUnitId" INTEGER NOT NULL,
    "includeChildren" BOOLEAN NOT NULL DEFAULT true,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserStructureAccess_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrganisationalUnit" (
    "companyId" INTEGER NOT NULL DEFAULT 1,
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "level" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "parentId" INTEGER,
    "code" TEXT,
    "nameAz" TEXT,
    "nameEn" TEXT,
    "unitTypeId" INTEGER,
    "managerPositionId" INTEGER,
    "validFrom" TIMESTAMPTZ(3),
    "validTo" TIMESTAMPTZ(3),
    "deletedAt" TIMESTAMPTZ(3),
    "deletedBy" TEXT,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrganisationalUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrganisationalUnitType" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL DEFAULT 1,
    "code" TEXT NOT NULL,
    "nameAz" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 1,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "OrganisationalUnitType_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UserStructureAccess_userId_idx" ON "UserStructureAccess"("userId");

-- CreateIndex
CREATE INDEX "UserStructureAccess_orgUnitId_idx" ON "UserStructureAccess"("orgUnitId");

-- CreateIndex
CREATE UNIQUE INDEX "UserStructureAccess_userId_orgUnitId_key" ON "UserStructureAccess"("userId", "orgUnitId");

-- CreateIndex
CREATE INDEX "OrganisationalUnit_parentId_idx" ON "OrganisationalUnit"("parentId");

-- CreateIndex
CREATE INDEX "OrganisationalUnit_companyId_active_idx" ON "OrganisationalUnit"("companyId", "active");

-- CreateIndex
CREATE INDEX "OrganisationalUnit_unitTypeId_idx" ON "OrganisationalUnit"("unitTypeId");

-- CreateIndex
CREATE UNIQUE INDEX "OrganisationalUnit_companyId_code_key" ON "OrganisationalUnit"("companyId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "OrganisationalUnitType_companyId_code_key" ON "OrganisationalUnitType"("companyId", "code");

-- AddForeignKey
ALTER TABLE "UserStructureAccess" ADD CONSTRAINT "UserStructureAccess_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserStructureAccess" ADD CONSTRAINT "UserStructureAccess_orgUnitId_fkey" FOREIGN KEY ("orgUnitId") REFERENCES "OrganisationalUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrganisationalUnit" ADD CONSTRAINT "OrganisationalUnit_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrganisationalUnit" ADD CONSTRAINT "OrganisationalUnit_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "OrganisationalUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrganisationalUnit" ADD CONSTRAINT "OrganisationalUnit_unitTypeId_fkey" FOREIGN KEY ("unitTypeId") REFERENCES "OrganisationalUnitType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrganisationalUnitType" ADD CONSTRAINT "OrganisationalUnitType_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

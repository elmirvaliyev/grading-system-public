-- Grading: versioned methodology (rules, parameters, formulas, boundaries, salary ranges) and assessments with inputs and results, linked to the Core Position.

-- Generated from prisma/schema.prisma; foreign keys to tables of earlier migrations are added here.



-- CreateTable
CREATE TABLE "ModelVersion" (
    "companyId" INTEGER NOT NULL DEFAULT 1,
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "versionNo" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "effectiveFrom" TIMESTAMPTZ(3),
    "effectiveTo" TIMESTAMPTZ(3),
    "gradeMethod" TEXT NOT NULL DEFAULT 'FORMULA',
    "salaryMethod" TEXT NOT NULL DEFAULT 'FORMULA',
    "notes" TEXT,
    "clonedFromId" INTEGER,
    "createdBy" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activatedAt" TIMESTAMPTZ(3),

    CONSTRAINT "ModelVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GradeLabel" (
    "id" SERIAL NOT NULL,
    "modelVersionId" INTEGER NOT NULL,
    "grade" INTEGER NOT NULL,
    "nameAz" TEXT NOT NULL DEFAULT '',
    "nameEn" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "GradeLabel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Factor" (
    "id" SERIAL NOT NULL,
    "modelVersionId" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAz" TEXT,
    "nameEn" TEXT,
    "parentCode" TEXT,
    "kind" TEXT NOT NULL,
    "weight" TEXT NOT NULL,
    "calcOrder" INTEGER NOT NULL DEFAULT 1,
    "sortOrder" INTEGER NOT NULL DEFAULT 1,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sourceType" TEXT,
    "attributeKey" TEXT,
    "formula" TEXT,
    "description" TEXT,

    CONSTRAINT "Factor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FactorOption" (
    "id" SERIAL NOT NULL,
    "factorId" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "labelAz" TEXT,
    "labelEn" TEXT,
    "coefficient" TEXT NOT NULL,
    "groupCode" TEXT,
    "description" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 1,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "FactorOption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Parameter" (
    "id" SERIAL NOT NULL,
    "modelVersionId" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAz" TEXT,
    "nameEn" TEXT,
    "value" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'number',
    "usedBy" TEXT,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "Parameter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Formula" (
    "id" SERIAL NOT NULL,
    "modelVersionId" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAz" TEXT,
    "nameEn" TEXT,
    "expression" TEXT NOT NULL,
    "description" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "Formula_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GradeBoundary" (
    "id" SERIAL NOT NULL,
    "modelVersionId" INTEGER NOT NULL,
    "grade" INTEGER NOT NULL,
    "minScore" TEXT NOT NULL,

    CONSTRAINT "GradeBoundary_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SalaryRange" (
    "id" SERIAL NOT NULL,
    "modelVersionId" INTEGER NOT NULL,
    "grade" INTEGER NOT NULL,
    "min" TEXT NOT NULL,
    "mid" TEXT NOT NULL,
    "max" TEXT NOT NULL,

    CONSTRAINT "SalaryRange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Assessment" (
    "id" SERIAL NOT NULL,
    "positionId" INTEGER NOT NULL,
    "modelVersionId" INTEGER NOT NULL,
    "note" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Assessment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssessmentInput" (
    "id" SERIAL NOT NULL,
    "assessmentId" INTEGER NOT NULL,
    "factorCode" TEXT NOT NULL,
    "value" TEXT,

    CONSTRAINT "AssessmentInput_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssessmentResult" (
    "id" SERIAL NOT NULL,
    "assessmentId" INTEGER NOT NULL,
    "totalScore" TEXT NOT NULL,
    "totalPct" TEXT NOT NULL,
    "grade" INTEGER,
    "salaryMin" TEXT,
    "salaryMid" TEXT,
    "salaryMax" TEXT,
    "maxScore" TEXT NOT NULL,
    "breakdown" TEXT NOT NULL,
    "warnings" TEXT NOT NULL DEFAULT '[]',
    "calculatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssessmentResult_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ModelVersion_companyId_status_idx" ON "ModelVersion"("companyId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "GradeLabel_modelVersionId_grade_key" ON "GradeLabel"("modelVersionId", "grade");

-- CreateIndex
CREATE UNIQUE INDEX "Factor_modelVersionId_code_key" ON "Factor"("modelVersionId", "code");

-- CreateIndex
CREATE INDEX "FactorOption_factorId_idx" ON "FactorOption"("factorId");

-- CreateIndex
CREATE UNIQUE INDEX "Parameter_modelVersionId_code_key" ON "Parameter"("modelVersionId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "Formula_modelVersionId_code_key" ON "Formula"("modelVersionId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "GradeBoundary_modelVersionId_grade_key" ON "GradeBoundary"("modelVersionId", "grade");

-- CreateIndex
CREATE UNIQUE INDEX "SalaryRange_modelVersionId_grade_key" ON "SalaryRange"("modelVersionId", "grade");

-- CreateIndex
CREATE INDEX "Assessment_modelVersionId_idx" ON "Assessment"("modelVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "Assessment_positionId_modelVersionId_key" ON "Assessment"("positionId", "modelVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentInput_assessmentId_factorCode_key" ON "AssessmentInput"("assessmentId", "factorCode");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentResult_assessmentId_key" ON "AssessmentResult"("assessmentId");

-- AddForeignKey
ALTER TABLE "ModelVersion" ADD CONSTRAINT "ModelVersion_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GradeLabel" ADD CONSTRAINT "GradeLabel_modelVersionId_fkey" FOREIGN KEY ("modelVersionId") REFERENCES "ModelVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Factor" ADD CONSTRAINT "Factor_modelVersionId_fkey" FOREIGN KEY ("modelVersionId") REFERENCES "ModelVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FactorOption" ADD CONSTRAINT "FactorOption_factorId_fkey" FOREIGN KEY ("factorId") REFERENCES "Factor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Parameter" ADD CONSTRAINT "Parameter_modelVersionId_fkey" FOREIGN KEY ("modelVersionId") REFERENCES "ModelVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Formula" ADD CONSTRAINT "Formula_modelVersionId_fkey" FOREIGN KEY ("modelVersionId") REFERENCES "ModelVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GradeBoundary" ADD CONSTRAINT "GradeBoundary_modelVersionId_fkey" FOREIGN KEY ("modelVersionId") REFERENCES "ModelVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalaryRange" ADD CONSTRAINT "SalaryRange_modelVersionId_fkey" FOREIGN KEY ("modelVersionId") REFERENCES "ModelVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Assessment" ADD CONSTRAINT "Assessment_positionId_fkey" FOREIGN KEY ("positionId") REFERENCES "Position"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Assessment" ADD CONSTRAINT "Assessment_modelVersionId_fkey" FOREIGN KEY ("modelVersionId") REFERENCES "ModelVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentInput" ADD CONSTRAINT "AssessmentInput_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "Assessment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentResult" ADD CONSTRAINT "AssessmentResult_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "Assessment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

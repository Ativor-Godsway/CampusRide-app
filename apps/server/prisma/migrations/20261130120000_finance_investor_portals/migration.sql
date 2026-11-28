-- Finance and investor portals (2026-11-30). Additive only: new tables,
-- the two starting finance accounts, and triggers that lock submitted
-- finance entries.

-- CreateEnum
CREATE TYPE "PortalRole" AS ENUM ('FINANCE', 'INVESTOR');

-- CreateEnum
CREATE TYPE "FinanceEntryType" AS ENUM ('OPENING', 'IN', 'OUT', 'TRANSFER', 'CORRECTION');

-- CreateEnum
CREATE TYPE "FinanceCategory" AS ENUM ('DRIVER_TOP_UPS', 'MARKETING', 'REGISTRATION_LEGAL', 'SERVERS_APPS', 'TRANSPORT', 'OTHER', 'INVESTMENT', 'COMMISSION', 'TRANSFER', 'OPENING');

-- CreateEnum
CREATE TYPE "FinanceMethod" AS ENUM ('MOMO', 'BANK', 'CASH');

-- CreateEnum
CREATE TYPE "FinanceFilePurpose" AS ENUM ('RECEIPT', 'BALANCE_SCREENSHOT');

-- CreateTable
CREATE TABLE "PortalUser" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "phone" VARCHAR(20) NOT NULL,
    "role" "PortalRole" NOT NULL,
    "passwordHash" VARCHAR(255) NOT NULL,
    "passwordSetAt" TIMESTAMP(3) NOT NULL,
    "disabledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PortalUser_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PortalSession" (
    "id" TEXT NOT NULL,
    "portalUserId" TEXT NOT NULL,
    "tokenHash" VARCHAR(64) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastActiveAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "ip" VARCHAR(64),
    "userAgent" VARCHAR(512),

    CONSTRAINT "PortalSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceAccount" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "holder" VARCHAR(120) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "FinanceAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceEntry" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "type" "FinanceEntryType" NOT NULL,
    "accountId" TEXT NOT NULL,
    "toAccountId" TEXT,
    "amountPesewas" INTEGER NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "category" "FinanceCategory" NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "counterparty" VARCHAR(120) NOT NULL,
    "method" "FinanceMethod" NOT NULL,
    "correctsId" TEXT,
    "correctionReason" VARCHAR(500),
    "correctionDeltaPesewas" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT NOT NULL,
    "createdByKind" VARCHAR(10) NOT NULL,
    "createdByName" VARCHAR(60) NOT NULL,

    CONSTRAINT "FinanceEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceBalanceCheck" (
    "id" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "typedPesewas" INTEGER NOT NULL,
    "expectedPesewas" INTEGER NOT NULL,
    "diffPesewas" INTEGER NOT NULL,
    "screenshotFileId" TEXT NOT NULL,

    CONSTRAINT "FinanceBalanceCheck_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceFile" (
    "id" TEXT NOT NULL,
    "purpose" "FinanceFilePurpose" NOT NULL,
    "fileName" VARCHAR(120) NOT NULL,
    "mimeType" VARCHAR(40) NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" VARCHAR(64) NOT NULL,
    "data" BYTEA NOT NULL,
    "uploadedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "entryId" TEXT,

    CONSTRAINT "FinanceFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceAlertSetting" (
    "id" TEXT NOT NULL DEFAULT 'finance-alerts',
    "admins" BOOLEAN NOT NULL DEFAULT true,
    "investors" BOOLEAN NOT NULL DEFAULT true,
    "extraPhones" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT,

    CONSTRAINT "FinanceAlertSetting_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PortalUser_phone_key" ON "PortalUser"("phone");

-- CreateIndex
CREATE UNIQUE INDEX "PortalSession_tokenHash_key" ON "PortalSession"("tokenHash");

-- CreateIndex
CREATE INDEX "PortalSession_portalUserId_idx" ON "PortalSession"("portalUserId");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceAccount_name_key" ON "FinanceAccount"("name");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceEntry_seq_key" ON "FinanceEntry"("seq");

-- CreateIndex
CREATE INDEX "FinanceEntry_occurredAt_idx" ON "FinanceEntry"("occurredAt");

-- CreateIndex
CREATE INDEX "FinanceEntry_accountId_idx" ON "FinanceEntry"("accountId");

-- CreateIndex
CREATE INDEX "FinanceEntry_correctsId_idx" ON "FinanceEntry"("correctsId");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceBalanceCheck_screenshotFileId_key" ON "FinanceBalanceCheck"("screenshotFileId");

-- CreateIndex
CREATE INDEX "FinanceBalanceCheck_accountId_idx" ON "FinanceBalanceCheck"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceBalanceCheck_entryId_accountId_key" ON "FinanceBalanceCheck"("entryId", "accountId");

-- CreateIndex
CREATE INDEX "FinanceFile_entryId_idx" ON "FinanceFile"("entryId");

-- CreateIndex
CREATE INDEX "FinanceFile_uploadedById_createdAt_idx" ON "FinanceFile"("uploadedById", "createdAt");

-- AddForeignKey
ALTER TABLE "PortalSession" ADD CONSTRAINT "PortalSession_portalUserId_fkey" FOREIGN KEY ("portalUserId") REFERENCES "PortalUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinanceEntry" ADD CONSTRAINT "FinanceEntry_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "FinanceAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinanceEntry" ADD CONSTRAINT "FinanceEntry_toAccountId_fkey" FOREIGN KEY ("toAccountId") REFERENCES "FinanceAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinanceEntry" ADD CONSTRAINT "FinanceEntry_correctsId_fkey" FOREIGN KEY ("correctsId") REFERENCES "FinanceEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinanceBalanceCheck" ADD CONSTRAINT "FinanceBalanceCheck_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "FinanceEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinanceBalanceCheck" ADD CONSTRAINT "FinanceBalanceCheck_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "FinanceAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinanceBalanceCheck" ADD CONSTRAINT "FinanceBalanceCheck_screenshotFileId_fkey" FOREIGN KEY ("screenshotFileId") REFERENCES "FinanceFile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinanceFile" ADD CONSTRAINT "FinanceFile_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "FinanceEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- The two accounts the finance pages start with. Each still needs its
-- opening-balance entry (with a screenshot), submitted on the Finance page.
INSERT INTO "FinanceAccount" ("id", "name", "holder", "position")
VALUES ('fin-main', 'Main account', 'Owner (holds the investment)', 0),
       ('fin-float', 'Operations float', 'Finance (GCB account)', 1)
ON CONFLICT DO NOTHING;

-- Submitted entries are locked: no UPDATE and no DELETE, from the app or
-- anyone else, unless the session deliberately sets
-- campusride.finance_unlock = 'on' (test clean-up only). Mistakes are fixed
-- with a CORRECTION entry.
CREATE OR REPLACE FUNCTION finance_locked() RETURNS trigger AS $$
BEGIN
  IF current_setting('campusride.finance_unlock', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  RAISE EXCEPTION 'Finance entries are locked once submitted (%): use a correction entry', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "FinanceEntry_locked"
BEFORE UPDATE OR DELETE ON "FinanceEntry"
FOR EACH ROW EXECUTE FUNCTION finance_locked();

CREATE TRIGGER "FinanceBalanceCheck_locked"
BEFORE UPDATE OR DELETE ON "FinanceBalanceCheck"
FOR EACH ROW EXECUTE FUNCTION finance_locked();

-- A file may be attached once (entryId from null to an entry, nothing else
-- changing), and an unattached upload may be deleted. Nothing else.
CREATE OR REPLACE FUNCTION finance_file_locked() RETURNS trigger AS $$
BEGIN
  IF current_setting('campusride.finance_unlock', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD."entryId" IS NULL THEN RETURN OLD; END IF;
  ELSIF OLD."entryId" IS NULL AND NEW."entryId" IS NOT NULL
    AND NEW."data" = OLD."data" AND NEW."sha256" = OLD."sha256"
    AND NEW."purpose" = OLD."purpose" AND NEW."uploadedById" = OLD."uploadedById" THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Finance files are locked once attached to an entry';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "FinanceFile_locked"
BEFORE UPDATE OR DELETE ON "FinanceFile"
FOR EACH ROW EXECUTE FUNCTION finance_file_locked();

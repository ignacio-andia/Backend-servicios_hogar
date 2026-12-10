-- RF-38: el administrador pide mas informacion a las partes del reclamo.

-- CreateEnum
CREATE TYPE "ClaimInfoTarget" AS ENUM ('CLIENTE', 'TRABAJADOR');

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'RECLAMO_INFO_SOLICITADA';
ALTER TYPE "NotificationType" ADD VALUE 'RECLAMO_INFO_RESPONDIDA';

-- CreateTable
CREATE TABLE "claim_info_requests" (
    "id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "target" "ClaimInfoTarget" NOT NULL,
    "question" VARCHAR(1000) NOT NULL,
    "asked_by_id" UUID NOT NULL,
    "asked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answer" VARCHAR(2000),
    "answered_at" TIMESTAMPTZ(3),

    CONSTRAINT "claim_info_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "claim_info_requests_claim_id_asked_at_idx" ON "claim_info_requests"("claim_id", "asked_at");

-- AddForeignKey
ALTER TABLE "claim_info_requests" ADD CONSTRAINT "claim_info_requests_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "claims"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
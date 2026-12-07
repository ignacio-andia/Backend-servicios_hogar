-- RF-36: medidas del administrador por inasistencia.

-- CreateEnum
CREATE TYPE "NoShowMeasure" AS ENUM ('ADVERTENCIA', 'SUSPENSION', 'DESESTIMADA');

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'INASISTENCIA_MEDIDA';

-- AlterEnum
ALTER TYPE "AuditEntityType" ADD VALUE 'INASISTENCIA';

-- AlterTable
ALTER TABLE "no_show_reports" ADD COLUMN "measure" "NoShowMeasure",
ADD COLUMN "measure_note" VARCHAR(1000),
ADD COLUMN "measured_at" TIMESTAMPTZ(3),
ADD COLUMN "measured_by_id" UUID;

-- CreateIndex
CREATE INDEX "no_show_reports_reported_at_idx" ON "no_show_reports"("reported_at");
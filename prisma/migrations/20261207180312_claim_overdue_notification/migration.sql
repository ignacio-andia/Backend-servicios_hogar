-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'RECLAMO_VENCIDO';

-- AlterTable
ALTER TABLE "claims" ADD COLUMN     "overdue_notified_at" TIMESTAMPTZ(3);

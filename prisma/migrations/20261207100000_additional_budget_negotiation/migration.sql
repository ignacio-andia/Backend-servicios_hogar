-- CU-27 A1: el presupuesto adicional se puede negociar. El cliente, en lugar de
-- aceptar o rechazar, puede contraofertar; el trabajador responde aceptando,
-- con otra contraoferta o rechazando, hasta el maximo de rondas de RF-23
-- (decision del docente). Agrega la ronda, el turno, el maximo de rondas y
-- quien respondio, y una tabla de solo insercion con cada ronda. No borra
-- datos: los adicionales existentes quedan en su ronda 1 y lo que ya se
-- respondio fue respondido por el cliente (era el unico que podia).

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'PRESUPUESTO_ADICIONAL_CONTRAOFERTA';

-- AlterTable
ALTER TABLE "additional_budgets" ADD COLUMN "round" SMALLINT NOT NULL DEFAULT 1,
ADD COLUMN "turn" "OfferParty" NOT NULL DEFAULT 'CLIENTE',
ADD COLUMN "max_rounds" SMALLINT NOT NULL DEFAULT 3,
ADD COLUMN "responded_by" "OfferParty";

-- Los adicionales ya respondidos son de estado final y el trigger impide
-- modificarlos: se desactiva solo para completar este dato.
ALTER TABLE "additional_budgets" DISABLE TRIGGER "additional_budgets_guard";
UPDATE "additional_budgets" SET "responded_by" = 'CLIENTE'
WHERE "status" IN ('ACEPTADO', 'RECHAZADO');
ALTER TABLE "additional_budgets" ENABLE TRIGGER "additional_budgets_guard";

-- CreateTable
CREATE TABLE "additional_budget_rounds" (
    "id" UUID NOT NULL,
    "budget_id" UUID NOT NULL,
    "round" SMALLINT NOT NULL,
    "party" "OfferParty" NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "note" VARCHAR(500),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "additional_budget_rounds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "additional_budget_rounds_budget_id_round_key" ON "additional_budget_rounds"("budget_id", "round");

-- AddForeignKey
ALTER TABLE "additional_budget_rounds" ADD CONSTRAINT "additional_budget_rounds_budget_id_fkey" FOREIGN KEY ("budget_id") REFERENCES "additional_budgets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "additional_budget_rounds" ADD CONSTRAINT "additional_budget_rounds_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Ronda 1 de los adicionales existentes: la propuesta del trabajador asignado.
INSERT INTO "additional_budget_rounds" ("id", "budget_id", "round", "party", "amount", "created_by_id", "created_at")
SELECT gen_random_uuid(), b."id", 1, 'TRABAJADOR', b."amount", o."assigned_worker_id", b."created_at"
FROM "additional_budgets" b
JOIN "orders" o ON o."id" = b."order_id";

-- Reglas respaldadas por la BD (Prisma no genera CHECK).
-- Ronda dentro del maximo (1 a 10, como RF-23).
ALTER TABLE "additional_budgets" ADD CONSTRAINT "additional_budgets_round_check" CHECK (
  "max_rounds" BETWEEN 1 AND 10 AND "round" BETWEEN 1 AND "max_rounds"
);
-- Solo un adicional aceptado o rechazado tiene quien respondio.
-- Solo un adicional aceptado o rechazado tiene quien respondio; la aplicacion
-- siempre lo registra al responder.
ALTER TABLE "additional_budgets" ADD CONSTRAINT "additional_budgets_responded_by_consistent" CHECK (
  "responded_by" IS NULL OR "status" IN ('ACEPTADO', 'RECHAZADO')
);
-- Montos positivos; rondas impares del trabajador y pares del cliente.
ALTER TABLE "additional_budget_rounds" ADD CONSTRAINT "additional_budget_rounds_values_check" CHECK (
  "amount" > 0
  AND "round" BETWEEN 1 AND 10
  AND (("round" % 2 = 1) = ("party" = 'TRABAJADOR'))
);

-- Historial de rondas de solo insercion.
CREATE TRIGGER "additional_budget_rounds_no_update_delete"
    BEFORE UPDATE OR DELETE ON "additional_budget_rounds"
    FOR EACH ROW EXECUTE FUNCTION "append_only_guard"();

CREATE TRIGGER "additional_budget_rounds_no_truncate"
    BEFORE TRUNCATE ON "additional_budget_rounds"
    FOR EACH STATEMENT EXECUTE FUNCTION "append_only_guard"();

-- Un adicional que ya no esta PENDIENTE sigue siendo final. Mientras se
-- negocia solo cambian el monto, la ronda (que no retrocede), el turno y la
-- respuesta: el pedido, el motivo, los materiales y el maximo de rondas no.
CREATE OR REPLACE FUNCTION additional_budgets_guard() RETURNS trigger AS $$
BEGIN
  IF OLD."status" <> 'PENDIENTE' THEN
    RAISE EXCEPTION 'El presupuesto adicional ya esta en estado final (%)', OLD."status";
  END IF;
  IF NEW."order_id" <> OLD."order_id"
    OR NEW."reason" <> OLD."reason"
    OR NEW."materials" <> OLD."materials"
    OR NEW."max_rounds" <> OLD."max_rounds"
    OR NEW."created_at" <> OLD."created_at" THEN
    RAISE EXCEPTION 'Los datos del presupuesto adicional % no se modifican', OLD."id";
  END IF;
  IF NEW."round" < OLD."round" THEN
    RAISE EXCEPTION 'La ronda del presupuesto adicional % no retrocede', OLD."id";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

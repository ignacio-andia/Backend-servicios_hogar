-- RF-23: la vigencia de las ofertas y el maximo de rondas pasan a ser
-- parametros que configura el administrador (antes eran fijos en el codigo:
-- 24 horas y 3 rondas). Crea la tabla versionada de parametros con la version 1
-- (24 h y 3 rondas) y guarda en cada oferta los parametros con que se creo.
-- No borra ni modifica datos: las ofertas existentes quedan con 24 h y 3 rondas,
-- que eran las reglas con que se crearon.

-- AlterEnum
-- Bitacora (RF-53): los cambios de parametros los registra el administrador.
ALTER TYPE "AuditEntityType" ADD VALUE 'CONFIGURACION_NEGOCIACION';

-- CreateTable
CREATE TABLE "negotiation_settings" (
    "id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "offer_validity_hours" SMALLINT NOT NULL,
    "max_rounds" SMALLINT NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "negotiation_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "negotiation_settings_version_key" ON "negotiation_settings"("version");

-- AddForeignKey
ALTER TABLE "negotiation_settings" ADD CONSTRAINT "negotiation_settings_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Reglas respaldadas por la BD (Prisma no genera CHECK). Una semana como
-- maximo de vigencia (lo que dura un pedido publicado) y hasta 10 rondas.
ALTER TABLE "negotiation_settings" ADD CONSTRAINT "negotiation_settings_values_check" CHECK (
  "version" >= 1
  AND "offer_validity_hours" BETWEEN 1 AND 168
  AND "max_rounds" BETWEEN 1 AND 10
);
-- Solo la version inicial (la crea esta migracion) no tiene autor.
ALTER TABLE "negotiation_settings" ADD CONSTRAINT "negotiation_settings_author_check" CHECK (
  "created_by_id" IS NOT NULL OR "version" = 1
);

-- Historial de solo insercion: un cambio crea otra version.
CREATE TRIGGER "negotiation_settings_no_update_delete"
    BEFORE UPDATE OR DELETE ON "negotiation_settings"
    FOR EACH ROW EXECUTE FUNCTION "append_only_guard"();

CREATE TRIGGER "negotiation_settings_no_truncate"
    BEFORE TRUNCATE ON "negotiation_settings"
    FOR EACH STATEMENT EXECUTE FUNCTION "append_only_guard"();

-- Version 1: los valores que tenia el sistema.
INSERT INTO "negotiation_settings" ("id", "version", "offer_validity_hours", "max_rounds", "created_by_id")
VALUES (gen_random_uuid(), 1, 24, 3, NULL);

-- AlterTable
-- Cada oferta guarda los parametros con que se creo: un cambio posterior no
-- altera una negociacion en curso.
ALTER TABLE "offers" ADD COLUMN "validity_hours" SMALLINT NOT NULL DEFAULT 24,
ADD COLUMN "max_rounds" SMALLINT NOT NULL DEFAULT 3;

-- La ronda ya no tiene un tope fijo de 3: el de la oferta.
ALTER TABLE "offers" DROP CONSTRAINT "offers_round_check";
ALTER TABLE "offers" ADD CONSTRAINT "offers_round_check" CHECK ("round" BETWEEN 1 AND "max_rounds");
ALTER TABLE "offers" ADD CONSTRAINT "offers_negotiation_parameters_check" CHECK (
  "validity_hours" BETWEEN 1 AND 168 AND "max_rounds" BETWEEN 1 AND 10
);
ALTER TABLE "offer_events" DROP CONSTRAINT "offer_events_round_check";
ALTER TABLE "offer_events" ADD CONSTRAINT "offer_events_round_check" CHECK ("round" BETWEEN 1 AND 10);

-- offers_guard: los parametros de negociacion de una oferta tampoco cambian.
CREATE OR REPLACE FUNCTION "offers_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF current_setting('app.audit_maintenance', true) = 'on' THEN
        RETURN NEW;
    END IF;
    IF OLD."status" <> 'VIGENTE' THEN
        RAISE EXCEPTION 'La oferta % está cerrada (%) y no se modifica', OLD."id", OLD."status"
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW."order_id" <> OLD."order_id"
        OR NEW."worker_id" <> OLD."worker_id"
        OR NEW."requires_visit" <> OLD."requires_visit"
        OR NEW."visit_cost" IS DISTINCT FROM OLD."visit_cost"
        OR NEW."materials_included" <> OLD."materials_included"
        OR NEW."proposed_start_at" <> OLD."proposed_start_at"
        OR NEW."estimated_duration_minutes" <> OLD."estimated_duration_minutes"
        OR NEW."validity_hours" <> OLD."validity_hours"
        OR NEW."max_rounds" <> OLD."max_rounds"
        OR NEW."created_at" <> OLD."created_at" THEN
        RAISE EXCEPTION 'Las condiciones de la oferta % no se modifican', OLD."id"
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW."round" < OLD."round" THEN
        RAISE EXCEPTION 'La ronda de la oferta % no retrocede', OLD."id"
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END;
$$;

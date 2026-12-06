-- RF-44 A1: un comentario con lenguaje ofensivo queda marcado para que lo
-- revise un administrador. La calificacion no se borra ni se edita: el
-- administrador la mantiene visible o la oculta (RF-46 A1), y ambas acciones
-- quedan en la bitacora (RF-53).

-- AlterEnum
ALTER TYPE "AuditEntityType" ADD VALUE 'CALIFICACION';

-- AlterTable
ALTER TABLE "reviews"
    ADD COLUMN "flagged_terms" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN "flagged_at" TIMESTAMPTZ(3),
    ADD COLUMN "flag_reviewed_at" TIMESTAMPTZ(3),
    ADD COLUMN "flag_reviewed_by_id" UUID;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_flag_reviewed_by_id_fkey" FOREIGN KEY ("flag_reviewed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Marcada si y solo si tiene palabras encontradas.
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_flagged_check"
    CHECK (("flagged_at" IS NULL) = (cardinality("flagged_terms") = 0));
-- La revision de la marca: quien y cuando van juntos, y solo si estaba marcada.
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_flag_review_check"
    CHECK (
        ("flag_reviewed_at" IS NULL) = ("flag_reviewed_by_id" IS NULL)
        AND ("flag_reviewed_at" IS NULL OR "flagged_at" IS NOT NULL)
    );

-- Bandeja del administrador: marcadas que nadie reviso y siguen visibles.
CREATE INDEX "reviews_pending_flag_idx" ON "reviews"("flagged_at")
    WHERE "flagged_at" IS NOT NULL
      AND "flag_reviewed_at" IS NULL
      AND "hidden_at" IS NULL;

-- Una calificacion solo admite dos cambios, cada uno una sola vez: ocultarla
-- (hidden_at) y registrar la revision de su marca (flag_reviewed_at). Ningun
-- otro dato cambia, la marca no se quita ni se agrega despues de crearla, y
-- una oculta ya no cambia. Nunca se borra.
CREATE OR REPLACE FUNCTION "reviews_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF current_setting('app.audit_maintenance', true) = 'on' THEN
        RETURN COALESCE(NEW, OLD);
    END IF;
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Las calificaciones no se borran (se ocultan)'
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD."hidden_at" IS NOT NULL
       OR NEW."id" <> OLD."id"
       OR NEW."order_id" <> OLD."order_id"
       OR NEW."author_id" <> OLD."author_id"
       OR NEW."target_id" <> OLD."target_id"
       OR NEW."author_role" <> OLD."author_role"
       OR NEW."rating" <> OLD."rating"
       OR NEW."comment" IS DISTINCT FROM OLD."comment"
       OR NEW."created_at" <> OLD."created_at"
       OR NEW."flagged_terms" IS DISTINCT FROM OLD."flagged_terms"
       OR NEW."flagged_at" IS DISTINCT FROM OLD."flagged_at"
       OR (OLD."flag_reviewed_at" IS NOT NULL
           AND (NEW."flag_reviewed_at" IS DISTINCT FROM OLD."flag_reviewed_at"
                OR NEW."flag_reviewed_by_id" IS DISTINCT FROM OLD."flag_reviewed_by_id")) THEN
        RAISE EXCEPTION 'Una calificacion solo puede ocultarse o registrar la revision de su marca'
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END;
$$;

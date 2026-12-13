-- RF-35: los dias que un pedido sigue publicado antes de vencer pasan a ser un
-- parametro que configura el administrador, junto a los de negociacion (antes
-- eran 7 dias fijos en el codigo). Las versiones existentes quedan con 7 dias,
-- que era la regla vigente, y cada version nueva debe indicar el valor.
-- No cambia el plazo de los pedidos ya publicados: expires_at se fija una sola
-- vez al publicar.

-- AlterTable
ALTER TABLE "negotiation_settings" ADD COLUMN "order_validity_days" SMALLINT NOT NULL DEFAULT 7;
ALTER TABLE "negotiation_settings" ALTER COLUMN "order_validity_days" DROP DEFAULT;

-- Mismo limite que la validacion del backend: de 1 a 30 dias.
ALTER TABLE "negotiation_settings" ADD CONSTRAINT "negotiation_settings_order_validity_check" CHECK (
  "order_validity_days" BETWEEN 1 AND 30
);

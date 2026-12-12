-- RF-11 (CU-11 paso 3): foto del perfil publico del trabajador. Se guarda
-- procesada (WebP cuadrado, sin metadatos) en el almacenamiento privado, como
-- las fotos de los pedidos; la base de datos solo guarda la clave. No modifica
-- datos existentes: ningun perfil tiene foto al aplicar la migracion.

-- AlterTable
ALTER TABLE "worker_profiles" ADD COLUMN "photo_key" VARCHAR(255),
ADD COLUMN "photo_size_bytes" INTEGER,
ADD COLUMN "photo_updated_at" TIMESTAMPTZ(3);

-- Las tres columnas van juntas y el tamano es positivo.
ALTER TABLE "worker_profiles" ADD CONSTRAINT "worker_profiles_photo_check" CHECK (
  ("photo_key" IS NULL AND "photo_size_bytes" IS NULL AND "photo_updated_at" IS NULL)
  OR ("photo_key" IS NOT NULL AND "photo_size_bytes" > 0 AND "photo_updated_at" IS NOT NULL)
);

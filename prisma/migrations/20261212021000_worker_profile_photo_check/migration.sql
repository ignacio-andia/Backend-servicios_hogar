-- Corrige worker_profiles_photo_check (RF-11): con photo_key y photo_updated_at
-- pero photo_size_bytes NULL, la comparacion "> 0" daba NULL y el CHECK lo
-- aceptaba. Ahora el tamano tambien es obligatorio cuando hay foto.
ALTER TABLE "worker_profiles" DROP CONSTRAINT "worker_profiles_photo_check";

ALTER TABLE "worker_profiles" ADD CONSTRAINT "worker_profiles_photo_check" CHECK (
  ("photo_key" IS NULL AND "photo_size_bytes" IS NULL AND "photo_updated_at" IS NULL)
  OR (
    "photo_key" IS NOT NULL
    AND "photo_size_bytes" IS NOT NULL
    AND "photo_size_bytes" > 0
    AND "photo_updated_at" IS NOT NULL
  )
);

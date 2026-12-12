-- RF-41 criterio 2: comprobante adjunto a una declaracion de pago, guardado
-- solo como referencia. La columna reference_file_key ya existia (reservada);
-- se agrega el peso del archivo procesado y una regla que exige las dos juntas.
ALTER TABLE "payment_declarations" ADD COLUMN "reference_size_bytes" INTEGER;

ALTER TABLE "payment_declarations"
  ADD CONSTRAINT "payment_declarations_reference_check" CHECK (
    ("reference_file_key" IS NULL AND "reference_size_bytes" IS NULL)
    OR (
      "reference_file_key" IS NOT NULL
      AND "reference_size_bytes" IS NOT NULL
      AND "reference_size_bytes" > 0
    )
  );

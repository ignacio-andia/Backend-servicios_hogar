-- RF-18 criterio 1 (CU-18 paso 3): aviso a los trabajadores con una oferta
-- vigente cuando el cliente modifica el pedido.
ALTER TYPE "NotificationType" ADD VALUE 'PEDIDO_EDITADO';

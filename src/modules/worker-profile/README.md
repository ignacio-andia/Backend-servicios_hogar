# WorkerProfileModule: perfil del trabajador y zona (RF-06 a RF-13, RF-47)

Los endpoints, estados y documentos están en el [README raíz](../../../README.md)
y en los [contratos](../../../docs/frontend-api-contracts/README.md). Este
documento explica las reglas de **RF-13** y cómo debe usarlas otro módulo.

## Cambio de zona (RF-13)

- Solo un perfil `APROBADO` solicita un cambio; una solicitud `PENDIENTE` a la
  vez. El trabajador puede retirarla; el administrador la aprueba o rechaza.
- **No se puede solicitar con trabajo activo** (`TRABAJO_ACTIVO`):
  - `PEDIDOS` (la registra OrdersModule): pedidos asignados en
    `ACTIVE_ORDER_STATUSES`, es decir, de `ACORDADO` a `EN_RECLAMO`.
  - `OFERTAS` (la registra OffersModule): ofertas `VIGENTE` sin vencer de pedidos
    `PUBLICADO` o `EN_NEGOCIACION` sin vencer.
- `CERRADO` y `CANCELADO` no cuentan, ni las ofertas `ACEPTADA` o cerradas.

## Con una solicitud pendiente

| Categoría              | Operaciones                                                                                                                                                 | ¿Permitido? |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Nuevas oportunidades   | Ver pedidos disponibles que no está negociando; crear una oferta; figurar en `findApprovedWorkers`; recibir una asignación sin oferta vigente en ese pedido | **No**      |
| Negociaciones abiertas | Contraofertar (cualquiera de las partes), aceptar, rechazar y retirar                                                                                       | Sí          |
| Trabajos acordados     | Visita y su cobro, anticipo y saldo, inicio, presupuesto adicional, finalización, conformidad y cancelación                                                 | Sí          |
| Consultas              | Pedidos que está negociando, ofertas, agenda, seguimiento, calificaciones                                                                                   | Sí          |

Como la solicitud exige no tener negociaciones ni trabajos activos y no se
pueden crear nuevos mientras está pendiente, en el uso normal conviven con ella
sobre todo los pagos de pedidos `CERRADO`. Las demás filas permitidas son la
garantía de que ningún compromiso existente se detiene.

Al aprobarse, la zona del perfil se reemplaza y los pedidos disponibles, las
ofertas nuevas y `findApprovedWorkers` usan la **zona nueva**. Los trabajos
anteriores no cambian.

## Validaciones para otros módulos

| Método (dentro de la transacción del llamador) | Uso                            | Perfil aprobado, cuenta activa y rol | Solicitud pendiente |
| ---------------------------------------------- | ------------------------------ | ------------------------------------ | ------------------- |
| `lockApprovedWorker(tx, userId)`               | Trabajo nuevo                  | 403                                  | 409                 |
| `lockApprovedWorkerForAgreedWork(tx, userId)`  | Compromisos que ya existen     | 403                                  | No la consulta      |
| `assertNoPendingZoneChange(tx, profileId)`     | Con el trabajador ya bloqueado | —                                    | 409                 |

Ante la duda use `lockApprovedWorker`: es el que protege la regla.
`canTakeNewWork` (elegibilidad) es `false` mientras haya una solicitud pendiente
y se refiere solo a oportunidades nuevas.

`OrdersService.transition()` asigna un trabajador con solicitud pendiente
únicamente si `OpenNegotiationRegistry` (lo implementa OffersModule) confirma una
oferta vigente suya en ese pedido.

## Concurrencia

Orden de bloqueos: **cuenta → trabajador → pedido → oferta → catálogos**.
Solicitar un cambio, ofertar, contraofertar, aceptar, asignar y decidir una
solicitud bloquean la fila del perfil, así que se ejecutan de a una por
trabajador. Contraofertar y aceptar deciden además el vencimiento con
`clock_timestamp()`, ya con los bloqueos, para no continuar una oferta que
venció para una solicitud que ya no la contó.

## Foto del perfil público (RF-11)

`WorkerPhotoService` guarda una sola foto por perfil en el almacenamiento
privado (`worker-photos/`). La procesa como las fotos de los pedidos
(orientación, sRGB, WebP sin metadatos) pero recorta un cuadrado de 400 px.
Reemplazar o quitar la foto encola la anterior en `pending_file_deletions`
dentro de la misma transacción y la borra después de confirmar; si la base de
datos falla, se borra la nueva. Las tres columnas `photo_*` de
`worker_profiles` van juntas (CHECK `worker_profiles_photo_check`).

La foto pública (`GET /api/workers/:workerId/photo`, en
`WorkerPhotosController`) usa el mismo criterio que el perfil público: solo
perfiles `APROBADO` de cuentas activas con rol de trabajador. Si el
trabajador es suspendido, la foto deja de verse sin borrarse.

## Búsqueda y trabajo en curso para el administrador (RF-47)

`GET /admin/profiles?search=` busca cada palabra en el nombre, el apellido o
el correo de la cuenta. El detalle (`GET /admin/profiles/:profileId`) trae
`activeWork`: los pedidos asignados activos y las ofertas vigentes, con las
mismas fuentes que `WorkerActiveWorkRegistry`, para que el administrador los
vea antes de suspender (CU-47 A1). Es solo informativo: la suspensión decide
con sus propios bloqueos.

## Indicador de inactividad de servicios (examen final SI1)

`GET /me/service-inactivity` avisa al trabajador qué servicios no recibieron
solicitudes en los últimos 30 días (`SERVICE_INACTIVITY_DAYS`). Sus
"servicios" son sus especialidades y las "solicitudes" son los pedidos de esa
categoría publicados en su zona actual. No cuentan los pedidos que el mismo
trabajador publicó como cliente ni los de otras zonas.

- Por especialidad: pedidos dentro de la ventana, fecha del último pedido (de
  cualquier fecha), días sin solicitudes e `inactive` si no hubo ninguno.
- Primero los inactivos y después los activos, cada grupo por nombre.
- Sin especialidades: lista vacía con un mensaje. Sin perfil: 404.
- La ventana se cuenta con el reloj de la base de datos. Solo lee: no cambia
  estados ni guarda nada.

Las reglas son funciones puras en `service-inactivity.ts` (pruebas en
`service-inactivity.spec.ts`); la consulta está en
`service-inactivity.service.ts` y la prueba e2e en
`test/service-inactivity.e2e-spec.ts`.

## Pendiente

Si aprobar un cambio devuelve el perfil a revisión (hoy no) y si al aprobar se
vuelve a verificar el trabajo activo (`recheckActiveWorkOnApproval`,
desactivado).

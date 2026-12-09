# 12. Parámetros de negociación (#126 a #128)

Contratos de la vigencia de las ofertas y del máximo de rondas (**RF-23**). Antes eran fijos en el código (24 horas y 3 rondas); ahora los configura el administrador, con esos valores por defecto (decisión del docente). Backend: `src/modules/offers/negotiation-settings.*` y migración `20261207000000_negotiation_settings`. Frontend: `src/app/features/negotiation/` (repositorio del frontend).

## Reglas

- **Versiones.** Cada cambio crea una versión nueva y las anteriores no se modifican (la tabla es de solo inserción). La vigente es la de número mayor. La migración crea la versión 1: 24 horas y 3 rondas.
- **Cada oferta guarda sus parámetros.** Al crearse, la oferta copia la vigencia y el máximo de rondas vigentes (`OfferView.validityHours` y `maxRounds`). Un cambio posterior **no** altera una negociación en curso: solo se aplica a las ofertas nuevas. Las ofertas creadas antes de la migración quedan con 24 h y 3 rondas, las reglas con que se crearon.
- **Vigencia.** Una oferta vence `validityHours` horas después de la última propuesta o contraoferta (reloj de la BD). El vencimiento automático no cambia.
- **Rondas.** La ronda 1 es la propuesta del trabajador y cada contraoferta suma una. Con la ronda `maxRounds` alcanzada ya no se puede contraofertar: queda aceptar o rechazar. Con `maxRounds` = 1 no hay contraofertas.
- **Límites** (los mismos que los `CHECK` de la BD): vigencia de 1 a 168 horas (una semana, lo que dura un pedido publicado) y de 1 a 10 rondas.
- **Bitácora.** #128 registra `entityType: CONFIGURACION_NEGOCIACION`, `action: EDICION`, `details: { version, previousVersion, before, after }`, con `before` y `after` = `{ offerValidityHours, maxRounds }`.

## Endpoints

| #   | Método y ruta                         | Rol                         | Respuesta                           | Errores                                                                        |
| --- | ------------------------------------- | --------------------------- | ----------------------------------- | ------------------------------------------------------------------------------ |
| 126 | `GET /api/negotiation-settings`       | Cualquiera con sesión (JWT) | `200` `NegotiationRulesView`        | `401`                                                                          |
| 127 | `GET /api/admin/negotiation-settings` | ADMINISTRADOR               | `200` `NegotiationSettingsOverview` | `401` · `403`                                                                  |
| 128 | `PUT /api/admin/negotiation-settings` | ADMINISTRADOR               | `200` `NegotiationSettingsOverview` | `400` validación · `401` · `403` · `409` valores iguales o versión concurrente |

- **#126** lo usan las pantallas de ofertas para explicar las reglas antes de crear una oferta.
- **#128** responde 409 con `"Los parámetros ya tienen esos valores: no se creó una versión nueva."` si no cambia nada, y con `"Otro administrador cambió los parámetros al mismo tiempo. Vuelve a intentarlo."` si dos administradores crean la misma versión a la vez.

## DTO de entrada (#128) `UpdateNegotiationSettingsDto`

Los dos obligatorios, enteros (`forbidNonWhitelisted`):

| Campo                | Rango | Significado                                                        |
| -------------------- | ----- | ------------------------------------------------------------------ |
| `offerValidityHours` | 1–168 | Horas que dura una oferta desde la última propuesta o contraoferta |
| `maxRounds`          | 1–10  | Rondas de una negociación: la propuesta y las contraofertas        |

Mensajes 400: `"<campo> debe ser un número entero"` y `"<campo> debe estar entre <mín> y <máx>"`.

## Respuestas

### `NegotiationRulesView` (#126)

| Propiedad            | Tipo   | Notas                     |
| -------------------- | ------ | ------------------------- |
| `version`            | number | Versión vigente           |
| `offerValidityHours` | number | Horas de vigencia (1–168) |
| `maxRounds`          | number | Rondas permitidas (1–10)  |

### `NegotiationSettingsView` (una versión; extiende `NegotiationRulesView`)

| Propiedad   | Tipo                                                  | Nullable | Notas                                         |
| ----------- | ----------------------------------------------------- | -------- | --------------------------------------------- |
| `id`        | string                                                | no       |                                               |
| `createdAt` | string                                                | no       |                                               |
| `createdBy` | `{ id: string, firstName: string, lastName: string }` | **sí**   | `null` en la versión 1 (la creó la migración) |

### `NegotiationSettingsOverview` (#127, #128)

| Propiedad | Tipo                        | Notas                                      |
| --------- | --------------------------- | ------------------------------------------ |
| `current` | `NegotiationSettingsView`   | La versión vigente                         |
| `history` | `NegotiationSettingsView[]` | Todas, de la más reciente a la más antigua |

### Cambios en `OfferView` (#69 a #77)

| Propiedad       | Tipo   | Notas                                             |
| --------------- | ------ | ------------------------------------------------- |
| `validityHours` | number | Horas de vigencia que guardó la oferta al crearse |
| `maxRounds`     | number | Rondas que guardó la oferta al crearse            |

El 409 de #74 al no quedar rondas pasa a decir `"Se alcanzó el máximo de <maxRounds> rondas: la oferta ya no admite contraofertas."`.

## Tipos TypeScript

```ts
export interface NegotiationRules {
  version: number;
  offerValidityHours: number;
  maxRounds: number;
}
export interface NegotiationSettings extends NegotiationRules {
  id: string;
  createdAt: string;
  createdBy: { id: string; firstName: string; lastName: string } | null;
}
export interface NegotiationSettingsOverview {
  current: NegotiationSettings;
  history: NegotiationSettings[];
}
export interface UpdateNegotiationSettingsRequest {
  offerValidityHours: number;
  maxRounds: number;
}
```

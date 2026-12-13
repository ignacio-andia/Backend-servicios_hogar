# 12. Negociación: parámetros (#126 a #128) y contraoferta del presupuesto adicional (#129)

Contratos de la vigencia de las ofertas y del máximo de rondas (**RF-23**) y de los días que un pedido sigue publicado antes de vencer (**RF-35**). Antes eran fijos en el código (24 horas, 3 rondas y 7 días); ahora los configura el administrador, con esos valores por defecto (decisión del docente). Backend: `src/modules/offers/negotiation-settings.*` y migraciones `20261207000000_negotiation_settings` y `20261213010000_order_validity_days`. Frontend: `src/app/features/negotiation/` (repositorio del frontend).

La contraoferta del presupuesto adicional (**CU-27 A1**, #129) usa el mismo máximo de rondas; está al final de esta página.

## Reglas

- **Versiones.** Cada cambio crea una versión nueva y las anteriores no se modifican (la tabla es de solo inserción). La vigente es la de número mayor. La migración crea la versión 1: 24 horas, 3 rondas y 7 días.
- **Cada oferta guarda sus parámetros.** Al crearse, la oferta copia la vigencia y el máximo de rondas vigentes (`OfferView.validityHours` y `maxRounds`). Un cambio posterior **no** altera una negociación en curso: solo se aplica a las ofertas nuevas. Las ofertas creadas antes de la migración quedan con 24 h y 3 rondas, las reglas con que se crearon.
- **Vigencia.** Una oferta vence `validityHours` horas después de la última propuesta o contraoferta (reloj de la BD). El vencimiento automático no cambia.
- **Vigencia del pedido (RF-35).** Un pedido nuevo vence `orderValidityDays` días después de publicarse (`OrderView.expiresAt`, reloj de la BD). El plazo se fija una sola vez al publicar: cambiar el parámetro no altera los pedidos ya publicados.
- **Rondas.** La ronda 1 es la propuesta del trabajador y cada contraoferta suma una. Con la ronda `maxRounds` alcanzada ya no se puede contraofertar: queda aceptar o rechazar. Con `maxRounds` = 1 no hay contraofertas.
- **Límites** (los mismos que los `CHECK` de la BD): vigencia de una oferta de 1 a 168 horas, de 1 a 10 rondas y vigencia de un pedido de 1 a 30 días.
- **Presupuestos adicionales.** El máximo de rondas también limita la negociación de un presupuesto adicional (CU-27 A1, más abajo); la vigencia no se aplica a los adicionales.
- **Bitácora.** #128 registra `entityType: CONFIGURACION_NEGOCIACION`, `action: EDICION`, `details: { version, previousVersion, before, after }`, con `before` y `after` = `{ offerValidityHours, maxRounds, orderValidityDays }`.

## Endpoints

| #   | Método y ruta                         | Rol                         | Respuesta                           | Errores                                                                        |
| --- | ------------------------------------- | --------------------------- | ----------------------------------- | ------------------------------------------------------------------------------ |
| 126 | `GET /api/negotiation-settings`       | Cualquiera con sesión (JWT) | `200` `NegotiationRulesView`        | `401`                                                                          |
| 127 | `GET /api/admin/negotiation-settings` | ADMINISTRADOR               | `200` `NegotiationSettingsOverview` | `401` · `403`                                                                  |
| 128 | `PUT /api/admin/negotiation-settings` | ADMINISTRADOR               | `200` `NegotiationSettingsOverview` | `400` validación · `401` · `403` · `409` valores iguales o versión concurrente |

- **#126** lo usan las pantallas de ofertas para explicar las reglas antes de crear una oferta.
- **#128** responde 409 con `"Los parámetros ya tienen esos valores: no se creó una versión nueva."` si no cambia nada, y con `"Otro administrador cambió los parámetros al mismo tiempo. Vuelve a intentarlo."` si dos administradores crean la misma versión a la vez.

## DTO de entrada (#128) `UpdateNegotiationSettingsDto`

Los tres obligatorios, enteros (`forbidNonWhitelisted`):

| Campo                | Rango | Significado                                                        |
| -------------------- | ----- | ------------------------------------------------------------------ |
| `offerValidityHours` | 1–168 | Horas que dura una oferta desde la última propuesta o contraoferta |
| `maxRounds`          | 1–10  | Rondas de una negociación: la propuesta y las contraofertas        |
| `orderValidityDays`  | 1–30  | Días que un pedido sigue publicado antes de vencer (RF-35)         |

Mensajes 400: `"<campo> debe ser un número entero"` y `"<campo> debe estar entre <mín> y <máx>"`.

## Respuestas

### `NegotiationRulesView` (#126)

| Propiedad            | Tipo   | Notas                                |
| -------------------- | ------ | ------------------------------------ |
| `version`            | number | Versión vigente                      |
| `offerValidityHours` | number | Horas de vigencia (1–168)            |
| `maxRounds`          | number | Rondas permitidas (1–10)             |
| `orderValidityDays`  | number | Días de vigencia de un pedido (1–30) |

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
  orderValidityDays: number; // RF-35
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
  orderValidityDays: number; // RF-35
}
```

## Contraoferta del presupuesto adicional (CU-27 A1, #129)

Antes el cliente solo podía aceptar (#88) o rechazar (#113) el presupuesto adicional que proponía el trabajador. Ahora las dos partes negocian el monto, como en las ofertas (decisión del docente: el cliente también puede contraofertar). Backend: `src/modules/service-workflow/budget-negotiation.ts`, `ServiceWorkflowService.counterAdditionalBudget()` y migración `20261207100000_additional_budget_negotiation`.

### Reglas

- **Rondas y turnos.** La propuesta del trabajador (#86) es la ronda 1 y deja el turno al cliente. Quien tiene el turno acepta (#88), rechaza (#113) o contraoferta (#129). Cada contraoferta suma una ronda y pasa el turno a la otra parte: las rondas impares son del trabajador y las pares del cliente.
- **Máximo de rondas.** Cada adicional guarda el `maxRounds` vigente al proponerse (#126–#128). Alcanzado ese número, ya no se contraoferta: queda aceptar o rechazar. Un cambio posterior de los parámetros no afecta a un adicional ya propuesto. Con `maxRounds` = 1 el cliente solo acepta o rechaza, como antes.
- **Sin vencimiento.** A diferencia de una oferta, el adicional no vence: el trabajo sigue detenido (`PRESUPUESTO_ADICIONAL_PENDIENTE`) hasta que alguien responda o el cliente cancele el trabajo (#90; el adicional queda `SIN_EFECTO_POR_CANCELACION`).
- **Qué cambia.** Solo el monto, con una nota opcional. El motivo y los materiales son los de la propuesta. `amount` es siempre el monto vigente, el de la última ronda.
- **Aceptar (#88).** Quien tiene el turno acepta el monto vigente: el cliente, la propuesta o la contraoferta del trabajador; el trabajador, la contraoferta del cliente. El adicional queda `ACEPTADO` con ese monto, se suma al monto acordado y el trabajo continúa (`EN_EJECUCION`). Motivo en el historial del pedido: `"Presupuesto adicional aceptado"` (ronda 1) o `"Presupuesto adicional acordado en la ronda <N>: Bs <monto>"`.
- **Rechazar (#113).** Quien tiene el turno rechaza: sin acuerdo no hay trabajo extra. El adicional queda `RECHAZADO`, el trabajo se detiene y el pedido se cierra (`CERRADO`), con las mismas consecuencias de RF-27: solo queda el cobro de la visita. Motivo: `"Presupuesto adicional rechazado"` (el cliente) o `"Contraoferta del presupuesto adicional rechazada por el trabajador"`, seguido de `": <motivo>"` si se envía.
- **Historial de rondas.** Cada ronda queda en `additional_budget_rounds`, de solo inserción. La migración crea la ronda 1 de los adicionales existentes y marca `respondedBy: CLIENTE` en los que ya estaban respondidos.
- **Garantías de la BD.** `CHECK`: ronda entre 1 y `max_rounds` (1 a 10); rondas impares del trabajador y pares del cliente; montos mayores que 0; solo un adicional `ACEPTADO` o `RECHAZADO` tiene `responded_by`. El trigger `additional_budgets_guard` impide cambiar el pedido, el motivo, los materiales, `max_rounds` y la fecha de creación, y que la ronda retroceda. El invariante de cierre (`WorkflowInvariantHooks`) solo deja pasar a `CERRADO` con el rechazo del cliente dueño o, tras su contraoferta, el del trabajador asignado.

### Endpoints

| #   | Método y ruta                                                         | Rol                                                                      | Entrada                      | Respuesta                                                     |
| --- | --------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------- | ------------------------------------------------------------- |
| 129 | `POST /api/orders/:orderId/additional-budgets/:budgetId/counteroffer` | `CLIENTE` dueño o `TRABAJADOR` asignado con perfil aprobado, en su turno | `CounterAdditionalBudgetDto` | `200` `{ status: "PRESUPUESTO_ADICIONAL_PENDIENTE", budget }` |
| 88  | `POST /api/orders/:orderId/additional-budgets/:budgetId/accept`       | Ídem (antes solo el cliente)                                             | sin cuerpo                   | `200` `{ status: "EN_EJECUCION", budget }`                    |
| 113 | `POST /api/orders/:orderId/additional-budgets/:budgetId/reject`       | Ídem (antes solo el cliente)                                             | `RejectAdditionalBudgetDto`  | `200` `{ status: "CERRADO", budget }`                         |

Errores de los tres:

- **400:** datos inválidos (#129: `amount` con otro formato, `note` de más de 500 caracteres o propiedades no declaradas; #113: `reason` de más de 400) y `"El monto adicional debe ser mayor a cero."`.
- **403:** rol sin acceso (por ejemplo, solo `ADMINISTRADOR`) o trabajador con el perfil no aprobado.
- **404:** `"El pedido no existe"` si quien llama no es el cliente dueño ni el trabajador asignado; `"El presupuesto adicional no existe"`.
- **409:** `"Ahora le toca responder al cliente: no puede <contraofertar|aceptar|rechazar> todavía."` (o `"…al trabajador…"`); `"Se alcanzó el máximo de <maxRounds> rondas: el presupuesto adicional ya no admite contraofertas."`; `"El presupuesto adicional ya fue respondido."`; `"El presupuesto adicional quedó sin efecto porque el trabajo se canceló."`; `"No se puede <acción> con el pedido en estado <estado>."`; y, en #129, `"El presupuesto adicional cambió mientras se procesaba la contraoferta. Vuelva a consultarlo."` si dos respuestas llegan a la vez.

### DTO de entrada (#129) `CounterAdditionalBudgetDto`

| Campo    | Tipo            | Omitir / null                                      | Restricciones                                  |
| -------- | --------------- | -------------------------------------------------- | ---------------------------------------------- |
| `amount` | string o número | Obligatorio                                        | Hasta 8 enteros y 2 decimales, **mayor que 0** |
| `note`   | string          | Omitible; `""` o solo espacios equivalen a ausente | Hasta 500 caracteres (recortado)               |

Mensaje 400 del formato: `"amount debe ser un monto positivo con hasta 2 decimales"`.

### Cambios en `AdditionalBudgetView` (#82, #86, #88, #113, #129)

| Propiedad     | Tipo                          | Nullable | Notas                                                                |
| ------------- | ----------------------------- | -------- | -------------------------------------------------------------------- |
| `amount`      | string                        | no       | Monto vigente: el de la última ronda (el acordado, si se aceptó)     |
| `round`       | number                        | no       | Ronda actual (1 = la propuesta del trabajador)                       |
| `maxRounds`   | number                        | no       | Rondas permitidas, guardadas al proponer el adicional                |
| `turn`        | `OfferParty`                  | no       | Quién debe responder; solo cuenta mientras `status` es `PENDIENTE`   |
| `respondedBy` | `OfferParty`                  | **sí**   | Quién aceptó o rechazó; `null` si sigue pendiente o quedó sin efecto |
| `rounds`      | `AdditionalBudgetRoundView[]` | no       | La propuesta y las contraofertas, de la primera a la última          |

`AdditionalBudgetRoundView`: `round` (number), `party` (`OfferParty`), `amount` (string), `note` (string o `null`) y `createdAt` (string).

### Avisos y línea de tiempo

- **`PRESUPUESTO_ADICIONAL_CONTRAOFERTA`** (nuevo `NotificationType`): a la otra parte, con el monto y la ronda.
- **`PRESUPUESTO_ADICIONAL_ACEPTADO`** y **`PRESUPUESTO_ADICIONAL_RECHAZADO`**: al trabajador si respondió el cliente (como antes); al cliente si el trabajador respondió su contraoferta (títulos `"Contraoferta aceptada"` y `"Contraoferta rechazada"`).
- **Línea de tiempo (#112):** un evento `ADICIONAL_CONTRAOFERTA` por cada contraoferta, con quien la hizo como actor y `details: { budgetId, round, amount, note }`. `ADICIONAL_PROPUESTO` muestra el monto de la ronda 1; `ADICIONAL_ACEPTADO` y `ADICIONAL_RECHAZADO`, el monto final y como actor a quien respondió.

### Tipos TypeScript (CU-27 A1)

```ts
export interface AdditionalBudgetRound {
  round: number;
  party: OfferParty;
  amount: string;
  note: string | null;
  createdAt: string;
}
export interface AdditionalBudget {
  id: string;
  orderId: string;
  amount: string;
  reason: string;
  materials: string;
  status: AdditionalBudgetStatus;
  round: number;
  maxRounds: number;
  turn: OfferParty;
  respondedBy: OfferParty | null;
  respondedAt: string | null;
  createdAt: string;
  rounds: AdditionalBudgetRound[];
}
export interface CounterAdditionalBudgetRequest {
  amount: string;
  note?: string;
}
```

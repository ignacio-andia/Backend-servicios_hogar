/**
 * Indicador de inactividad de los servicios del trabajador (examen final SI1).
 *
 * En ArreglaloYA los "servicios" de un prestador son sus especialidades: las
 * categorias que atiende en su zona. Las "solicitudes" son los pedidos que
 * publican los clientes. Un servicio esta inactivo si en los ultimos
 * SERVICE_INACTIVITY_DAYS dias no se publico ningun pedido de esa categoria en
 * la zona del trabajador. No se cuentan los pedidos que el propio trabajador
 * publico como cliente: esos no son solicitudes que el reciba.
 *
 * Son funciones puras: reciben los conteos ya consultados y la hora de la base
 * de datos, para poder probarlas sin base.
 */

/** Ventana del indicador, en dias, contada hacia atras desde ahora. */
export const SERVICE_INACTIVITY_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Una especialidad del trabajador con los pedidos de su categoria y zona. */
export interface ServiceActivityRow {
  categoryId: string;
  categoryName: string;
  categoryActive: boolean;
  /** Pedidos publicados desde el inicio de la ventana (inclusive). */
  recentRequests: number;
  /** Fecha del ultimo pedido de la categoria en la zona, de cualquier fecha. */
  lastRequestAt: Date | null;
}

export interface ServiceActivityView {
  categoryId: string;
  categoryName: string;
  /** Una categoria desactivada no recibe pedidos nuevos. */
  categoryActive: boolean;
  /** Pedidos recibidos dentro de la ventana. */
  requestsInWindow: number;
  lastRequestAt: string | null;
  /** Dias completos desde el ultimo pedido; null si nunca hubo uno. */
  daysWithoutRequests: number | null;
  /** true si no hubo ningun pedido dentro de la ventana. */
  inactive: boolean;
  message: string;
}

export interface ServiceInactivityView {
  windowDays: number;
  /** Inicio de la ventana: ahora menos windowDays dias. */
  since: string;
  zone: { id: string; name: string };
  /** Primero los inactivos; dentro de cada grupo, por nombre. */
  services: ServiceActivityView[];
  totalServices: number;
  inactiveCount: number;
  message: string;
}

/** Inicio de la ventana: ahora menos `days` dias. */
export function inactivityWindowStart(
  now: Date,
  days: number = SERVICE_INACTIVITY_DAYS,
): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

/** Dias completos entre dos fechas; nunca negativo. */
export function wholeDaysBetween(from: Date, to: Date): number {
  return Math.max(0, Math.floor((to.getTime() - from.getTime()) / DAY_MS));
}

/** Clasifica una especialidad: activa si tuvo al menos un pedido en la ventana. */
export function classifyService(
  row: ServiceActivityRow,
  now: Date,
  days: number = SERVICE_INACTIVITY_DAYS,
): ServiceActivityView {
  const inactive = row.recentRequests === 0;
  const daysWithoutRequests =
    row.lastRequestAt === null
      ? null
      : wholeDaysBetween(row.lastRequestAt, now);
  return {
    categoryId: row.categoryId,
    categoryName: row.categoryName,
    categoryActive: row.categoryActive,
    requestsInWindow: row.recentRequests,
    lastRequestAt: row.lastRequestAt?.toISOString() ?? null,
    daysWithoutRequests,
    inactive,
    message: serviceMessage(row, inactive, daysWithoutRequests, days),
  };
}

function serviceMessage(
  row: ServiceActivityRow,
  inactive: boolean,
  daysWithoutRequests: number | null,
  days: number,
): string {
  const disabled = row.categoryActive
    ? ''
    : ' La categoría está desactivada: no recibe pedidos nuevos.';
  if (!inactive) {
    const count = row.recentRequests;
    return `${count} ${count === 1 ? 'solicitud' : 'solicitudes'} en los últimos ${days} días.${disabled}`;
  }
  if (daysWithoutRequests === null) {
    return `Todavía no recibió solicitudes en su zona.${disabled}`;
  }
  return `Sin solicitudes en los últimos ${days} días: la última fue hace ${daysWithoutRequests} días.${disabled}`;
}

/** Resumen del indicador para el trabajador. */
export function summarizeServiceActivity(
  rows: readonly ServiceActivityRow[],
  now: Date,
  zone: { id: string; name: string },
  days: number = SERVICE_INACTIVITY_DAYS,
): ServiceInactivityView {
  const services = rows
    .map((row) => classifyService(row, now, days))
    .sort(
      (a, b) =>
        Number(b.inactive) - Number(a.inactive) ||
        a.categoryName.localeCompare(b.categoryName, 'es'),
    );
  const inactiveCount = services.filter((service) => service.inactive).length;
  return {
    windowDays: days,
    since: inactivityWindowStart(now, days).toISOString(),
    zone,
    services,
    totalServices: services.length,
    inactiveCount,
    message: summaryMessage(services.length, inactiveCount, days),
  };
}

function summaryMessage(total: number, inactive: number, days: number): string {
  if (total === 0) {
    return 'Aún no registró especialidades: agregue al menos una en su perfil para ver la actividad de sus servicios.';
  }
  if (inactive === 0) {
    return `Todos sus servicios recibieron solicitudes en los últimos ${days} días.`;
  }
  if (inactive === total) {
    return total === 1
      ? `Su servicio no recibió solicitudes en los últimos ${days} días.`
      : `Ninguno de sus ${total} servicios recibió solicitudes en los últimos ${days} días.`;
  }
  return inactive === 1
    ? `1 de sus ${total} servicios no recibió solicitudes en los últimos ${days} días.`
    : `${inactive} de sus ${total} servicios no recibieron solicitudes en los últimos ${days} días.`;
}

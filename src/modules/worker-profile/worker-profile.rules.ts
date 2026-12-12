import { WorkerProfileStatus } from '../../generated/prisma/enums.js';
import { ActiveWorkKind } from './active-work.registry.js';

// Estados en los que el trabajador puede corregir datos, especialidades y
// documentos (CU-06 A2 y CU-07: completando o corrigiendo su perfil).
// RECHAZADO no es terminal (v1.0 §5): el trabajador corrige y vuelve a
// enviar; el rechazo y su motivo quedan en el historial. La zona sigue fija
// fuera de BORRADOR (RF-13, decision del equipo).
// SUSPENDIDO (T4-F7): puede regularizar su perfil (datos, especialidades y
// documentos) pero sigue SUSPENDIDO: no puede enviarlo a revision (ver
// SUBMITTABLE_STATUSES) ni recupera permisos. Solo un administrador lo
// reactiva, y solo si cumple los requisitos vigentes.
export const EDITABLE_STATUSES: readonly WorkerProfileStatus[] = [
  WorkerProfileStatus.BORRADOR,
  WorkerProfileStatus.OBSERVADO,
  WorkerProfileStatus.RECHAZADO,
  WorkerProfileStatus.SUSPENDIDO,
];

// Estados desde los que el trabajador puede enviar el perfil a revision
// (BORRADOR -> PENDIENTE; OBSERVADO o RECHAZADO -> PENDIENTE, como reenvio).
// No incluye SUSPENDIDO: editar no le permite salir de la suspension.
export const SUBMITTABLE_STATUSES: readonly WorkerProfileStatus[] = [
  WorkerProfileStatus.BORRADOR,
  WorkerProfileStatus.OBSERVADO,
  WorkerProfileStatus.RECHAZADO,
];

// La zona solo se elige directamente antes del primer envio (RF-13).
export const ZONE_DIRECTLY_EDITABLE_STATUS = WorkerProfileStatus.BORRADOR;

/**
 * Estados del perfil desde los que se puede pedir un cambio de zona: solo
 * APROBADO (especificacion v1.0 §4, T4.2). BORRADOR elige la zona
 * directamente; PENDIENTE, OBSERVADO, RECHAZADO y SUSPENDIDO no pueden pedirla.
 */
export const ZONE_REQUEST_ALLOWED_STATUSES: readonly WorkerProfileStatus[] = [
  WorkerProfileStatus.APROBADO,
];

/**
 * Estados del perfil para los que un administrador no puede aprobar una
 * solicitud pendiente (especificacion v1.0 §4). Se vuelve a leer con la fila
 * del trabajador bloqueada, dentro de la transaccion de la decision.
 */
export const ZONE_APPROVAL_BLOCKED_STATUSES: readonly WorkerProfileStatus[] = [
  WorkerProfileStatus.SUSPENDIDO,
  WorkerProfileStatus.RECHAZADO,
];

export interface ZoneChangePolicy {
  /**
   * Si el administrador debe indicar un motivo no vacio al rechazar.
   * Confirmado por la especificacion v1.0 §4 (T4.2): es obligatorio.
   */
  rejectionCommentRequired: boolean;
  /** Trabajo activo que impide pedir el cambio (regla confirmada). */
  activeWorkSources: readonly ActiveWorkKind[];
  /**
   * PENDIENTE DE CONFIRMAR CON EL DOCENTE: si al aprobar se vuelve a verificar
   * que el trabajador no tenga pedidos u ofertas activos. La verificacion esta
   * implementada (dentro de la transaccion y con la fila del trabajador
   * bloqueada) pero desactivada: la regla confirmada solo habla de solicitar.
   */
  recheckActiveWorkOnApproval: boolean;
}

/**
 * Politica de solicitudes de cambio de zona (RF-13), centralizada aqui.
 *
 * PENDIENTE DE CONFIRMAR CON EL DOCENTE (B): si al aprobar un cambio de zona
 * el perfil debe volver a revision. Hoy la aprobacion solo reemplaza la zona;
 * el efecto esta aislado en ZoneChangeRequestsService.applyApprovedChange
 * para poder agregarlo sin cambiar la entidad ni el flujo.
 */
export const ZONE_CHANGE_POLICY: ZoneChangePolicy = {
  rejectionCommentRequired: true,
  activeWorkSources: [ActiveWorkKind.PEDIDOS, ActiveWorkKind.OFERTAS],
  recheckActiveWorkOnApproval: false,
};

/**
 * Cambios de estado que solo puede hacer un administrador (modulo de
 * verificacion, RF-10 y RF-47). El trabajador nunca llega a estos estados.
 */
export const ADMIN_TRANSITIONS: Readonly<
  Partial<Record<WorkerProfileStatus, readonly WorkerProfileStatus[]>>
> = {
  [WorkerProfileStatus.PENDIENTE]: [
    WorkerProfileStatus.APROBADO,
    WorkerProfileStatus.OBSERVADO,
    WorkerProfileStatus.RECHAZADO,
  ],
  [WorkerProfileStatus.APROBADO]: [WorkerProfileStatus.SUSPENDIDO],
  [WorkerProfileStatus.SUSPENDIDO]: [WorkerProfileStatus.APROBADO],
};

/**
 * Estados que un administrador puede asignar por HTTP (destinos de
 * ADMIN_TRANSITIONS). Que la transicion sea valida desde el estado actual lo
 * decide ADMIN_TRANSITIONS en el servicio.
 */
export const ADMIN_TARGET_STATUSES = [
  WorkerProfileStatus.APROBADO,
  WorkerProfileStatus.OBSERVADO,
  WorkerProfileStatus.RECHAZADO,
  WorkerProfileStatus.SUSPENDIDO,
] as const;

/**
 * RF-13 (especificacion v1.0 §4, T4.3): mientras el trabajador tenga una
 * solicitud de cambio de zona PENDIENTE no recibe oportunidades nuevas: no ve
 * pedidos que no este negociando, no crea ofertas, no es candidato y no se le asigna un pedido sin una
 * negociacion abierta. Las negociaciones ya abiertas (contraofertar y aceptar)
 * y los trabajos acordados continuan con normalidad.
 */
export const PENDING_ZONE_CHANGE_BLOCKS_NEW_WORK_MESSAGE =
  'Tiene una solicitud de cambio de zona pendiente: no puede ofertar ni tomar trabajos nuevos hasta que se resuelva o la retire.';

/**
 * Estados en los que un administrador puede reasignar la zona de un perfil, y
 * solo si su zona actual fue desactivada (T4.4; OBSERVADO y PENDIENTE desde
 * T4-F2; SUSPENDIDO desde T4-F7, para regularizarse). Ninguno puede cambiar la
 * zona ni pedir un cambio, y sin una zona activa no se puede reenviar, aprobar
 * ni reactivar. El perfil conserva su estado. No se admiten APROBADO (pide un
 * cambio de zona) ni BORRADOR (elige la zona directamente).
 */
export const ZONE_REASSIGNMENT_STATUSES: readonly WorkerProfileStatus[] = [
  WorkerProfileStatus.RECHAZADO,
  WorkerProfileStatus.OBSERVADO,
  WorkerProfileStatus.PENDIENTE,
  WorkerProfileStatus.SUSPENDIDO,
];

// Decisiones que deben explicarse al trabajador (RF-10 y CU-03 A1).
export const STATUSES_REQUIRING_REASON: readonly WorkerProfileStatus[] = [
  WorkerProfileStatus.OBSERVADO,
  WorkerProfileStatus.RECHAZADO,
  WorkerProfileStatus.SUSPENDIDO,
];

/**
 * RF-12: indicacion del perfil publico. Describe los requisitos que se exigen
 * al aprobar (pendingRequirementsFor), sin datos del trabajador ni de sus
 * documentos. Si cambian esos requisitos, hay que actualizar este texto.
 * PENDIENTE DE CONFIRMAR CON EL DOCENTE: la redaccion.
 */
export const PROFILE_REVIEW_INDICATION = {
  title: 'Perfil revisado por el equipo',
  detail:
    'Antes de publicarlo, el equipo revisó este perfil. Para aprobarlo se exige teléfono de contacto, al menos una especialidad, zona de atención y horarios.',
} as const;

// Mensajes de CU-03 para quien aun no puede usar funciones de trabajador.
export const NOT_APPROVED_MESSAGES: Readonly<
  Record<WorkerProfileStatus, string>
> = {
  BORRADOR:
    'Su perfil de trabajador aún no fue enviado a revisión. Complételo y envíelo.',
  PENDIENTE: 'Su perfil de trabajador está pendiente de revisión.',
  OBSERVADO:
    'Su perfil de trabajador tiene observaciones. Corríjalo y vuelva a enviarlo.',
  APROBADO: 'Su perfil de trabajador está aprobado.',
  RECHAZADO:
    'Su perfil de trabajador fue rechazado y no puede ofrecer servicios. Puede corregirlo y volver a enviarlo a revisión.',
  SUSPENDIDO: 'Su perfil de trabajador está suspendido.',
};

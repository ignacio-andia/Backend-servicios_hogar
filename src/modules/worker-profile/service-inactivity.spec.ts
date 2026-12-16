import {
  classifyService,
  inactivityWindowStart,
  SERVICE_INACTIVITY_DAYS,
  ServiceActivityRow,
  summarizeServiceActivity,
  wholeDaysBetween,
} from './service-inactivity.js';

const NOW = new Date('2026-12-15T18:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY_MS);
const ZONE = { id: 'zone-1', name: 'Norte' };

const row = (
  overrides: Partial<ServiceActivityRow> = {},
): ServiceActivityRow => ({
  categoryId: 'cat-1',
  categoryName: 'Plomería',
  categoryActive: true,
  recentRequests: 0,
  lastRequestAt: null,
  ...overrides,
});

describe('Indicador de inactividad de servicios', () => {
  it('la ventana es de 30 dias contados desde ahora', () => {
    expect(SERVICE_INACTIVITY_DAYS).toBe(30);
    expect(inactivityWindowStart(NOW).toISOString()).toBe(
      '2026-11-15T18:00:00.000Z',
    );
  });

  it('cuenta dias completos y nunca devuelve negativos', () => {
    expect(wholeDaysBetween(daysAgo(10), NOW)).toBe(10);
    expect(wholeDaysBetween(new Date(NOW.getTime() - DAY_MS + 1), NOW)).toBe(0);
    expect(wholeDaysBetween(new Date(NOW.getTime() + DAY_MS), NOW)).toBe(0);
  });

  describe('classifyService', () => {
    it('con al menos una solicitud en la ventana el servicio esta activo', () => {
      const view = classifyService(
        row({ recentRequests: 2, lastRequestAt: daysAgo(3) }),
        NOW,
      );
      expect(view).toMatchObject({
        inactive: false,
        requestsInWindow: 2,
        daysWithoutRequests: 3,
        lastRequestAt: daysAgo(3).toISOString(),
        message: '2 solicitudes en los últimos 30 días.',
      });
    });

    it('usa el singular con una sola solicitud', () => {
      const view = classifyService(
        row({ recentRequests: 1, lastRequestAt: daysAgo(29) }),
        NOW,
      );
      expect(view.message).toBe('1 solicitud en los últimos 30 días.');
    });

    it('sin solicitudes en la ventana pero con una antigua: inactivo e indica hace cuanto', () => {
      const view = classifyService(
        row({ recentRequests: 0, lastRequestAt: daysAgo(45) }),
        NOW,
      );
      expect(view).toMatchObject({
        inactive: true,
        requestsInWindow: 0,
        daysWithoutRequests: 45,
        message:
          'Sin solicitudes en los últimos 30 días: la última fue hace 45 días.',
      });
    });

    it('sin ninguna solicitud nunca: inactivo y sin fecha', () => {
      const view = classifyService(row(), NOW);
      expect(view).toMatchObject({
        inactive: true,
        lastRequestAt: null,
        daysWithoutRequests: null,
        message: 'Todavía no recibió solicitudes en su zona.',
      });
    });

    it('avisa cuando la categoria esta desactivada', () => {
      const view = classifyService(row({ categoryActive: false }), NOW);
      expect(view.inactive).toBe(true);
      expect(view.message).toContain(
        'La categoría está desactivada: no recibe pedidos nuevos.',
      );
    });
  });

  describe('summarizeServiceActivity', () => {
    it('sin especialidades no hay servicios y lo explica', () => {
      const view = summarizeServiceActivity([], NOW, ZONE);
      expect(view).toMatchObject({
        windowDays: 30,
        since: '2026-11-15T18:00:00.000Z',
        zone: ZONE,
        services: [],
        totalServices: 0,
        inactiveCount: 0,
      });
      expect(view.message).toContain('Aún no registró especialidades');
    });

    it('todos activos', () => {
      const view = summarizeServiceActivity(
        [row({ recentRequests: 1, lastRequestAt: daysAgo(1) })],
        NOW,
        ZONE,
      );
      expect(view.inactiveCount).toBe(0);
      expect(view.message).toBe(
        'Todos sus servicios recibieron solicitudes en los últimos 30 días.',
      );
    });

    it('pone primero los inactivos y luego ordena por nombre', () => {
      const view = summarizeServiceActivity(
        [
          row({
            categoryId: 'a',
            categoryName: 'Albañilería',
            recentRequests: 3,
          }),
          row({ categoryId: 'p', categoryName: 'Pintura' }),
          row({ categoryId: 'e', categoryName: 'Electricidad' }),
        ],
        NOW,
        ZONE,
      );
      expect(view.services.map((s) => s.categoryName)).toEqual([
        'Electricidad',
        'Pintura',
        'Albañilería',
      ]);
      expect(view.totalServices).toBe(3);
      expect(view.inactiveCount).toBe(2);
      expect(view.message).toBe(
        '2 de sus 3 servicios no recibieron solicitudes en los últimos 30 días.',
      );
    });

    it('mensajes cuando hay un solo inactivo o todos lo estan', () => {
      const one = summarizeServiceActivity(
        [row({ categoryId: 'a', recentRequests: 1 }), row({ categoryId: 'b' })],
        NOW,
        ZONE,
      );
      expect(one.message).toBe(
        '1 de sus 2 servicios no recibió solicitudes en los últimos 30 días.',
      );
      const single = summarizeServiceActivity([row()], NOW, ZONE);
      expect(single.message).toBe(
        'Su servicio no recibió solicitudes en los últimos 30 días.',
      );
      const all = summarizeServiceActivity(
        [row({ categoryId: 'a' }), row({ categoryId: 'b' })],
        NOW,
        ZONE,
      );
      expect(all.message).toBe(
        'Ninguno de sus 2 servicios recibió solicitudes en los últimos 30 días.',
      );
    });
  });
});

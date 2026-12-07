import { measureNotification } from './no-show.rules.js';

describe('medidas por inasistencia (RF-36)', () => {
  it('la advertencia avisa al trabajador con el pedido', () => {
    const notice = measureNotification('ADVERTENCIA', 'o1');
    expect(notice?.type).toBe('INASISTENCIA_MEDIDA');
    expect(notice?.title).toBe('Advertencia por inasistencia');
    expect(notice?.resource).toEqual({ type: 'PEDIDO', id: 'o1' });
  });

  it('la suspension y la desestimacion no generan este aviso', () => {
    // La suspension ya avisa con PERFIL_SUSPENDIDO (WorkerProfileModule).
    expect(measureNotification('SUSPENSION', 'o1')).toBeNull();
    expect(measureNotification('DESESTIMADA', 'o1')).toBeNull();
  });
});
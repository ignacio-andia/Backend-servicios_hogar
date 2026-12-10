import {
  infoAnsweredNotification,
  infoRequestedNotification,
} from './claim-info.rules.js';

describe('avisos de informacion del reclamo (RF-38)', () => {
  it('a la parte la lleva a su pedido', () => {
    const notice = infoRequestedNotification('o1');
    expect(notice.type).toBe('RECLAMO_INFO_SOLICITADA');
    expect(notice.resource).toEqual({ type: 'PEDIDO', id: 'o1' });
  });

  it('al administrador le dice quien respondio y lo lleva al reclamo', () => {
    expect(infoAnsweredNotification('c1', 'CLIENTE').message).toContain('El cliente');
    const notice = infoAnsweredNotification('c1', 'TRABAJADOR');
    expect(notice.type).toBe('RECLAMO_INFO_RESPONDIDA');
    expect(notice.message).toContain('El trabajador');
    expect(notice.resource).toEqual({ type: 'RECLAMO', id: 'c1' });
  });
});
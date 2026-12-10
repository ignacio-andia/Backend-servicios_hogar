import { ConflictException } from '@nestjs/common';
import {
  assertBudgetTurn,
  assertCanCounterBudget,
  budgetPartyOf,
  NegotiatedBudget,
  otherBudgetParty,
} from './budget-negotiation.js';

const budget = (
  overrides: Partial<NegotiatedBudget> = {},
): NegotiatedBudget => ({
  status: 'PENDIENTE',
  round: 1,
  turn: 'CLIENTE',
  maxRounds: 3,
  ...overrides,
});

describe('negociacion del presupuesto adicional (CU-27 A1)', () => {
  it('identifica al cliente y al trabajador asignado; otro usuario no participa', () => {
    const order = { clientId: 'cliente-1', assignedWorkerId: 'trabajador-1' };
    expect(budgetPartyOf(order, 'cliente-1')).toBe('CLIENTE');
    expect(budgetPartyOf(order, 'trabajador-1')).toBe('TRABAJADOR');
    expect(budgetPartyOf(order, 'otro')).toBeNull();
    expect(otherBudgetParty('CLIENTE')).toBe('TRABAJADOR');
    expect(otherBudgetParty('TRABAJADOR')).toBe('CLIENTE');
  });

  it('permite responder a quien tiene el turno mientras quede ronda', () => {
    expect(() => assertCanCounterBudget(budget(), 'CLIENTE')).not.toThrow();
    expect(() =>
      assertCanCounterBudget(
        budget({ round: 2, turn: 'TRABAJADOR' }),
        'TRABAJADOR',
      ),
    ).not.toThrow();
    expect(() =>
      assertBudgetTurn(budget({ round: 3 }), 'CLIENTE', 'aceptar'),
    ).not.toThrow();
  });

  it.each([
    [
      'turno del cliente',
      budget(),
      'TRABAJADOR',
      'le toca responder al cliente',
    ],
    [
      'turno del trabajador',
      budget({ round: 2, turn: 'TRABAJADOR' }),
      'CLIENTE',
      'le toca responder al trabajador',
    ],
    ['ronda 3 de 3', budget({ round: 3 }), 'CLIENTE', 'máximo de 3 rondas'],
    ['con 1 ronda', budget({ maxRounds: 1 }), 'CLIENTE', 'máximo de 1 rondas'],
    [
      'ya respondido',
      budget({ status: 'ACEPTADO' }),
      'CLIENTE',
      'ya fue respondido',
    ],
    [
      'sin efecto',
      budget({ status: 'SIN_EFECTO_POR_CANCELACION' }),
      'CLIENTE',
      'quedó sin efecto',
    ],
  ] as const)(
    'rechaza la contraoferta: %s (409)',
    (_case, value, party, message) => {
      expect(() => assertCanCounterBudget(value, party)).toThrow(
        ConflictException,
      );
      expect(() => assertCanCounterBudget(value, party)).toThrow(message);
    },
  );

  it('aceptar o rechazar en la ultima ronda sigue permitido para quien tiene el turno', () => {
    const last = budget({ round: 3, turn: 'TRABAJADOR' });
    expect(() =>
      assertBudgetTurn(last, 'TRABAJADOR', 'rechazar'),
    ).not.toThrow();
    expect(() => assertBudgetTurn(last, 'CLIENTE', 'aceptar')).toThrow(
      'no puede aceptar todavía',
    );
  });
});

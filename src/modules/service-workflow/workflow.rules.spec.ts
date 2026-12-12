import {
  CONFORMITY_WINDOW_DAYS,
  computeConformityDeadline,
  isConformityWindowOver,
  isWithinConformityWindow,
} from './workflow.rules.js';
import {
  isNoShowReportAllowedAt,
  noShowReportableFrom,
} from './no-show-timing.policy.js';

const DAY = 24 * 60 * 60 * 1000;

describe('plazo de conformidad y reclamo (RN-10)', () => {
  const finishedAt = new Date('2026-11-30T15:00:00.000Z');
  const deadline = computeConformityDeadline(finishedAt);

  it('son 7 dias calendario exactos desde la finalizacion', () => {
    expect(CONFORMITY_WINDOW_DAYS).toBe(7);
    expect(deadline.getTime() - finishedAt.getTime()).toBe(7 * DAY);
  });

  it('el reclamo es valido hasta un instante antes del limite', () => {
    const justBefore = new Date(deadline.getTime() - 1);
    expect(isWithinConformityWindow(justBefore, deadline)).toBe(true);
    expect(isConformityWindowOver(justBefore, deadline)).toBe(false);
  });

  it('en el limite exacto y despues, el reclamo ya no es valido y el cierre procede', () => {
    for (const offset of [0, 1, DAY]) {
      const now = new Date(deadline.getTime() + offset);
      expect(isWithinConformityWindow(now, deadline)).toBe(false);
      expect(isConformityWindowOver(now, deadline)).toBe(true);
    }
  });

  it('reclamo y cierre nunca son validos a la vez ni se descartan a la vez', () => {
    for (const offset of [-DAY, -1, 0, 1, DAY]) {
      const now = new Date(deadline.getTime() + offset);
      expect(isWithinConformityWindow(now, deadline)).toBe(
        !isConformityWindowOver(now, deadline),
      );
    }
  });
});

describe('tolerancia de la inasistencia (RF-36)', () => {
  const proposedStartAt = new Date('2026-12-10T14:00:00Z');
  const at = (iso: string) =>
    isNoShowReportAllowedAt({
      now: new Date(iso),
      proposedStartAt,
      toleranceMinutes: 30,
    });

  it('se puede reportar desde el inicio acordado mas la tolerancia', () => {
    expect(noShowReportableFrom(proposedStartAt, 30)).toEqual(
      new Date('2026-12-10T14:30:00Z'),
    );
  });

  it('no antes de que termine la tolerancia, si justo al terminar', () => {
    expect(at('2026-12-10T13:00:00Z')).toBe(false);
    expect(at('2026-12-10T14:29:59Z')).toBe(false);
    expect(at('2026-12-10T14:30:00Z')).toBe(true);
    expect(at('2026-12-10T18:00:00Z')).toBe(true);
  });
});
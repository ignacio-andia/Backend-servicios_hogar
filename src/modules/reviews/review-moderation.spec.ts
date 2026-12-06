import {
  OFFENSIVE_TERMS,
  findOffensiveTerms,
  simplify,
  spellings,
} from './review-moderation.js';

describe('Marcado de lenguaje ofensivo (RF-44 A1)', () => {
  it('no marca comentarios normales ni vacios', () => {
    expect(findOffensiveTerms(null)).toEqual([]);
    expect(findOffensiveTerms('')).toEqual([]);
    expect(
      findOffensiveTerms(
        'Excelente trabajo, llegó puntual y dejó todo limpio. ¡Estupendo!',
      ),
    ).toEqual([]);
  });

  it('encuentra la palabra completa sin importar mayúsculas, tildes ni signos', () => {
    expect(findOffensiveTerms('Es un IDIOTA!!')).toEqual(['idiota']);
    expect(findOffensiveTerms('estúpido, no volvió')).toEqual(['estupido']);
    expect(findOffensiveTerms('IMBÉCIL')).toEqual(['imbecil']);
  });

  it('tolera letras alargadas sin confundir palabras parecidas', () => {
    expect(findOffensiveTerms('idiotaaaa')).toEqual(['idiota']);
    expect(findOffensiveTerms('perrrraaa')).toEqual(['perra']);
    expect(findOffensiveTerms('Me regaló una pera')).toEqual([]);
    expect(findOffensiveTerms('Usó la tarjeta')).toEqual([]);
  });

  it('no marca palabras que solo contienen una de la lista', () => {
    expect(
      findOffensiveTerms('El basurero estaba lleno; tomamos un carajillo'),
    ).toEqual([]);
  });

  it('devuelve cada palabra una sola vez, en el orden en que aparece', () => {
    expect(
      findOffensiveTerms('Ladrón y estafador. Un ladron cualquiera, LADRÓN'),
    ).toEqual(['ladron', 'estafador']);
  });

  it('la lista está escrita en la misma forma que se compara', () => {
    for (const term of OFFENSIVE_TERMS) {
      expect(simplify(term)).toBe(term);
      expect(spellings(term)).toContain(term);
    }
  });

  it('expande cada letra repetida a una o dos', () => {
    expect(spellings('perrraaa').sort()).toEqual(
      ['pera', 'peraa', 'perra', 'perraa'].sort(),
    );
    expect(spellings('pera')).toEqual(['pera']);
  });
});

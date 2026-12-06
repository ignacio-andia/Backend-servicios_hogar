/**
 * Marcado de lenguaje ofensivo en los comentarios (RF-44 A1: "comentario con
 * lenguaje ofensivo: el sistema lo marca para revision del administrador").
 *
 * Es una funcion pura: no oculta ni rechaza nada. Solo devuelve las palabras
 * encontradas; con alguna, la calificacion se guarda marcada y un
 * administrador decide si la mantiene visible o la oculta (RF-46 A1).
 *
 * La comparacion es por palabra completa y tolera mayusculas, tildes, signos
 * pegados y letras alargadas ("IDIOTAAA!!" encuentra "idiota"), sin marcar
 * palabras que solo contienen una de la lista ("estupendo") ni palabras
 * normales que se parecen ("pera" no es "perra").
 */

/** Lista base de insultos y groserias frecuentes, en minusculas y sin tildes. */
export const OFFENSIVE_TERMS: readonly string[] = [
  'idiota',
  'imbecil',
  'estupido',
  'estupida',
  'tarado',
  'tarada',
  'pendejo',
  'pendeja',
  'cojudo',
  'cojuda',
  'huevon',
  'huevona',
  'mierda',
  'carajo',
  'puta',
  'puto',
  'cabron',
  'cabrona',
  'maldito',
  'maldita',
  'basura',
  'ladron',
  'ladrona',
  'estafador',
  'estafadora',
  'retrasado',
  'retrasada',
  'subnormal',
  'mongolico',
  'zorra',
  'perra',
  'maricon',
  'conchudo',
  'conchuda',
  'jodido',
  'jodida',
];

const TERMS = new Set(OFFENSIVE_TERMS);
/** Mas tramos de letras repetidas que esto no se expanden (palabras raras). */
const MAX_REPEATED_RUNS = 6;

/** Minusculas y sin tildes ni dieresis ("ESTÚPIDO" -> "estupido"). */
export function simplify(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/**
 * Formas de la palabra con cada letra repetida reducida a una o a dos
 * ("perrraaa" -> "pera", "peraa", "perra", "perraa"). Asi "perrraaa" encuentra
 * "perra" y "pera" (sin repeticiones) se queda como esta.
 */
export function spellings(word: string): string[] {
  const runs = word.match(/(.)\1*/g) ?? [];
  if (runs.filter((run) => run.length > 1).length > MAX_REPEATED_RUNS) {
    return [word];
  }
  let forms = [''];
  for (const run of runs) {
    const options = run.length === 1 ? [run] : [run[0], run[0] + run[0]];
    forms = forms.flatMap((form) => options.map((option) => form + option));
  }
  return forms;
}

/**
 * Palabras de la lista que aparecen en el comentario, sin repetir y en el orden
 * en que aparecen. Vacio si no hay comentario o no tiene ninguna.
 */
export function findOffensiveTerms(
  comment: string | null | undefined,
): string[] {
  if (!comment) {
    return [];
  }
  const found = new Set<string>();
  for (const word of simplify(comment).split(/[^a-z0-9]+/)) {
    const term = spellings(word).find((form) => TERMS.has(form));
    if (term) {
      found.add(term);
    }
  }
  return [...found];
}

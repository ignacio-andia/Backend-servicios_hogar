import { describe, expect, it } from 'vitest';
import { isSwaggerEnabled } from './swagger.js';

describe('isSwaggerEnabled', () => {
  it('se publica por defecto fuera de producción', () => {
    expect(isSwaggerEnabled({ NODE_ENV: 'development' })).toBe(true);
    expect(isSwaggerEnabled({})).toBe(true);
  });

  it('se apaga por defecto en producción', () => {
    expect(isSwaggerEnabled({ NODE_ENV: 'production' })).toBe(false);
  });

  it('SWAGGER_ENABLED manda sobre NODE_ENV', () => {
    expect(isSwaggerEnabled({ NODE_ENV: 'production', SWAGGER_ENABLED: 'true' })).toBe(true);
    expect(isSwaggerEnabled({ NODE_ENV: 'development', SWAGGER_ENABLED: 'false' })).toBe(false);
  });

  it('acepta mayúsculas y espacios en SWAGGER_ENABLED', () => {
    expect(isSwaggerEnabled({ NODE_ENV: 'production', SWAGGER_ENABLED: ' TRUE ' })).toBe(true);
  });

  it('ignora valores no reconocidos y usa NODE_ENV', () => {
    expect(isSwaggerEnabled({ NODE_ENV: 'production', SWAGGER_ENABLED: 'quizas' })).toBe(false);
  });
});
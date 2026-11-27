/**
 * e2e-113 — hallazgo del TC-014: «Filtros de la vista» del Excel debe ser texto
 * legible, no JSON crudo.
 */
import { describeFilters } from './criteria-workbook';

describe('e2e-113 — describeFilters', () => {
  it('usa el texto que manda la vista', () => {
    expect(
      describeFilters({ label: ' Departamento: Antioquia · Criterio: K4 ' }),
    ).toBe('Departamento: Antioquia · Criterio: K4');
  });

  it('sin texto legible dice «Sin filtros», nunca JSON', () => {
    expect(describeFilters({})).toBe('Sin filtros');
    expect(describeFilters({ label: '  ' })).toBe('Sin filtros');
    expect(describeFilters({ departmentId: 'x' })).toBe('Sin filtros');
    expect(describeFilters(undefined)).toBe('Sin filtros');
  });

  it('acota el texto a 500 caracteres', () => {
    expect(describeFilters({ label: 'x'.repeat(900) })).toHaveLength(500);
  });
});

import {
  canonicalKey,
  isSelectable,
  keysFor,
  resolveSystemField,
  SYSTEM_FIELDS,
} from './system-field-registry';
import {
  assertAssignableSystemField,
  assertTypeCompatible,
} from './system-field-validation';

describe('system-field-registry', () => {
  it('no repite claves ni alias', () => {
    const all = SYSTEM_FIELDS.flatMap((d) => [d.key, ...d.aliases]);
    expect(new Set(all).size).toBe(all.length);
  });

  // Spec 104 (etapa C, DH8-8): los alias se retiraron; las claves viejas ya
  // no resuelven a la canónica.
  it('no quedan alias: las claves viejas no se reconocen', () => {
    expect(SYSTEM_FIELDS.every((d) => d.aliases.length === 0)).toBe(true);
    expect(canonicalKey('farm.mainCrop')).toBeNull();
    expect(canonicalKey('crop.canamo')).toBeNull();
    expect(canonicalKey('farm.hasCrop.canamo')).toBe('farm.hasCrop.canamo');
    expect(canonicalKey(' farmer.name ')).toBe('farmer.name');
    expect(canonicalKey('foo.bar')).toBeNull();
    expect(canonicalKey(null)).toBeNull();
  });

  it('keysFor devuelve solo la canónica (spec 104: sin alias)', () => {
    expect(keysFor('farm.crops')).toEqual(['farm.crops']);
    expect(keysFor('farm.mainCrop')).toEqual([]);
    expect(keysFor('farm.vereda')).toEqual(['farm.vereda']);
    expect(keysFor('nope')).toEqual([]);
  });

  it('las claves de rol en desuso son legacy y no seleccionables', () => {
    const def = resolveSystemField('farmer.isRespondent');
    expect(def?.status).toBe('legacy');
    expect(isSelectable(def!)).toBe(false);
    expect(isSelectable(resolveSystemField('farm.location')!)).toBe(true);
  });

  it('los destinos de selección múltiple admiten multiple_choice y repetirse', () => {
    for (const key of [
      'farm.mainAccessType',
      'farm.waterSourceType',
      'farm.electricitySourceType',
    ]) {
      const def = resolveSystemField(key)!;
      expect(def.multiValue).toBe(true);
      expect(def.questionTypes).toContain('multiple_choice');
    }
  });

  describe('validación', () => {
    it('rechaza claves desconocidas, legacy e incompatibles con códigos estables', () => {
      const codeOf = (fn: () => unknown) => {
        try {
          fn();
        } catch (e) {
          return (e as { getResponse: () => { code: string } }).getResponse()
            .code;
        }
        return null;
      };
      expect(
        codeOf(() => assertAssignableSystemField('foo.bar', 'open_text')),
      ).toBe('SYSTEM_FIELD_UNKNOWN');
      expect(
        codeOf(() =>
          assertAssignableSystemField('farmer.isRespondent', 'yes_no'),
        ),
      ).toBe('SYSTEM_FIELD_LEGACY');
      expect(
        codeOf(() => assertAssignableSystemField('farm.area', 'yes_no')),
      ).toBe('SYSTEM_FIELD_TYPE_MISMATCH');
    });

    it('acepta una legacy sin cambios y rechaza un alias retirado', () => {
      expect(
        assertAssignableSystemField('farmer.isRespondent', 'yes_no', {
          unchanged: true,
        }).key,
      ).toBe('farmer.isRespondent');
      // Spec 104 (etapa C, DH8-8): `farm.mainCrop` ya no es un alias de
      // `farm.crops`; asignarlo se rechaza como clave desconocida.
      let code: string | null = null;
      try {
        assertAssignableSystemField('farm.mainCrop', 'multiple_choice');
      } catch (e) {
        code = (e as { getResponse: () => { code: string } }).getResponse()
          .code;
      }
      expect(code).toBe('SYSTEM_FIELD_UNKNOWN');
    });

    it('assertTypeCompatible valida solo el tipo', () => {
      expect(() =>
        assertTypeCompatible(
          resolveSystemField('farm.area')!,
          'numeric_with_unit',
        ),
      ).not.toThrow();
    });
  });
});

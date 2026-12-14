import { catalogsForSystemField } from './metadata-catalogs';

describe('catalogsForSystemField', () => {
  it('farm.town solo admite municipios', () => {
    expect(catalogsForSystemField('farm.town')).toEqual(['town']);
  });

  it('farm.department solo admite departamentos', () => {
    expect(catalogsForSystemField('farm.department')).toEqual(['department']);
  });

  // Spec 104 (etapa C, DH8-8): los alias `farm.mainCrop` y `crop.*` se
  // retiraron; sus canónicas siguen fijando el catálogo de cultivos.
  it('farm.crops y farm.hasCrop.* solo admiten tipos de cultivo', () => {
    expect(catalogsForSystemField('farm.crops')).toEqual(['crop']);
    expect(catalogsForSystemField('farm.hasCrop.canamo')).toEqual(['crop']);
  });

  it('sin systemField o con uno que no fija catálogo admite los cuatro', () => {
    for (const field of [undefined, null, '', '  ', 'farmer.name']) {
      expect(catalogsForSystemField(field)).toEqual([
        'department',
        'town',
        'crop',
        'actorType',
      ]);
    }
  });
});

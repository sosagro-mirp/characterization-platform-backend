import { ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';

/**
 * Spec 115 (D115-8): un departamento o municipio usado por una condición de
 * campo —también de un criterio archivado, que puede restaurarse— o por el
 * ámbito de un criterio no se puede borrar: 409 con los criterios.
 */
export async function assertCatalogValueUnused(
  manager: EntityManager,
  kind: 'department' | 'town',
  id: string,
): Promise<void> {
  const field = kind === 'department' ? 'farm.department' : 'farm.town';
  const rows = await manager.query<{ name: string }[]>(
    `SELECT DISTINCT c.name
       FROM selection_criteria c
      WHERE EXISTS (
              SELECT 1 FROM selection_criterion_conditions k
               WHERE k.criterion_id = c.criterion_id
                 AND k.field = $2 AND $1::uuid = ANY(k.catalog_ids))
         ${
           kind === 'department'
             ? `OR EXISTS (
              SELECT 1 FROM selection_criterion_departments d
               WHERE d.criterion_id = c.criterion_id AND d.department_id = $1::uuid)`
             : ''
         }
      ORDER BY c.name`,
    [id, field],
  );
  if (rows.length > 0) {
    const noun = kind === 'department' ? 'departamento' : 'municipio';
    throw new ConflictException(
      `No se puede borrar el ${noun}: lo usan los criterios de selección ${rows
        .map((r) => `«${r.name}»`)
        .join(', ')}.`,
    );
  }
}

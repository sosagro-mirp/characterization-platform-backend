import { recordFieldDef } from './record-fields';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { DataSource, Repository } from 'typeorm';
import { farmsWithCorrections } from '../responses/corrected-farms';
import { DataExportLog } from '../production-units/entities/data-export-log.entity';
import { CriteriaMatrixService } from './criteria-matrix.service';
import { buildCriteriaWorkbook, VERDICT_LABEL } from './criteria-workbook';
import type { WorkbookInput } from './criteria-workbook';
import type { ConditionView } from './selection-criteria.service';

// Spec 113 — Excel de criterios sobre las fincas filtradas en la vista.
// Se registra en `data_export_logs` con `export_type = 'selection_criteria'`.

const SELECTION_LABEL: Record<string, string> = {
  included: 'Incluida',
  excluded: 'Excluida',
  in_review: 'En revisión',
};

export const OPERATOR_LABEL: Record<string, string> = {
  in: 'es alguna de',
  not_in: 'no es ninguna de',
  includes_any: 'incluye alguna de',
  includes_all: 'incluye todas',
  excludes_all: 'no incluye ninguna de',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  eq: '=',
  between: 'entre',
  is_true: 'es Sí',
  is_false: 'es No',
  answered: 'respondida',
};

/** Valores u opciones esperados, legibles. */
export function conditionValues(c: ConditionView): string {
  if (c.source === 'field' && c.catalogValues.length) {
    return c.catalogValues.map((v) => v.name).join('; ');
  }
  if (c.options.length) return c.options.map((o) => o.text).join('; ');
  if (c.operator === 'between') return `${c.value} y ${c.valueTo}`;
  if (c.value !== null) return String(c.value);
  return '';
}

interface ExportActor {
  userId: string | null;
  email: string;
}

@Injectable()
export class SelectionCriteriaExportService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly matrix: CriteriaMatrixService,
    @InjectRepository(DataExportLog)
    private readonly logs: Repository<DataExportLog>,
  ) {}

  async export(
    farmIds: string[],
    filters: Record<string, unknown>,
    actor: ExportActor,
  ): Promise<{ buffer: Buffer; rowCount: number }> {
    const { criteria, rows } = await this.matrix.matrix();
    const wanted = new Set(farmIds);
    const selected = rows.filter((r) => wanted.has(r.farmId));
    const ids = selected.map((r) => r.farmId);

    const details = ids.length
      ? await this.dataSource.query<
          {
            farm_id: string;
            name: string;
            department: string | null;
            town: string | null;
            crops: string | null;
            decision: string | null;
          }[]
        >(
          `SELECT f.farm_id, f.name, d.name AS department, t.name AS town,
                  (SELECT string_agg(c.name, '; ' ORDER BY c.name)
                     FROM farms_crops fc JOIN types_of_crops c ON c.crop_id = fc.crop_id
                    WHERE fc.farm_id = f.farm_id AND fc.archived_at IS NULL) AS crops,
                  s.status AS decision
             FROM farms f
             LEFT JOIN towns t ON t.town_id = f.town_id
             LEFT JOIN departments d ON d.department_id = t.department_id
             LEFT JOIN farm_selections s ON s.farm_id = f.farm_id
            WHERE f.farm_id = ANY($1::uuid[])`,
          [ids],
        )
      : [];
    const detail = new Map(details.map((d) => [d.farm_id, d]));
    // Spec 118 (D12) — fincas con respuestas corregidas tras sincronizar.
    const corrected = await farmsWithCorrections(this.dataSource, ids);
    const criterionName = new Map(criteria.map((c) => [c.criterionId, c.name]));

    const input: WorkbookInput = {
      criteria: criteria.map((c) => ({
        criterionId: c.criterionId,
        name: c.name,
        description: c.description,
        phase: c.phase,
        kind: c.kind,
        weight: c.weight,
        combination: c.combination,
        departments: c.departments.map((d) => d.name).join('; '),
        crops: c.crops.map((x) => x.name).join('; '),
        version: c.definitionVersion,
        archived: c.archived,
        isSensitive: c.isSensitive,
        conditions: c.conditions.flatMap((k) =>
          k.source === 'field'
            ? [
                {
                  conditionId: k.conditionId,
                  instrument: k.field?.startsWith('farmer.')
                    ? 'Ficha del productor'
                    : 'Ficha de la finca',
                  section: null,
                  question: k.fieldLabel ?? k.field ?? '',
                  questionType: k.questionType,
                  operator: OPERATOR_LABEL[k.operator] ?? k.operator,
                  values: conditionValues(k),
                  unit: recordFieldDef(k.field ?? '')?.unit ?? null,
                  quantifier:
                    k.quantifier === 'all'
                      ? 'Todas las unidades'
                      : 'Alguna unidad',
                  archived: false,
                },
              ]
            : k.questions.map((q) => ({
                conditionId: k.conditionId,
                instrument: q.instrumentCode
                  ? `${q.instrumentCode} — ${q.instrumentName}`
                  : q.instrumentName,
                section: q.sectionName,
                question: q.text,
                questionType: q.typeName,
                operator: OPERATOR_LABEL[k.operator] ?? k.operator,
                values: conditionValues(k),
                unit: k.unitOptions.map((o) => o.text).join('; ') || null,
                quantifier:
                  k.quantifier === 'all'
                    ? 'Todas las unidades'
                    : 'Alguna unidad',
                archived: q.archived,
              })),
        ),
      })),
      rows: selected.map((r) => {
        const d = detail.get(r.farmId);
        const pre = r.summary.preselection;
        const sel = r.summary.selection;
        const score = (s: typeof pre) =>
          s.desirableMax ? `${s.desirableScore}/${s.desirableMax}` : '';
        return {
          farmId: r.farmId,
          name: d?.name ?? r.farmId,
          department: d?.department ?? null,
          town: d?.town ?? null,
          crops: d?.crops ?? null,
          decision: d?.decision ? SELECTION_LABEL[d.decision] : null,
          corrected: corrected.has(r.farmId),
          results: Object.fromEntries(
            Object.entries(r.results).map(([id, cell]) => [
              id,
              {
                effective: cell.effective,
                adjusted: cell.override !== null,
                incomplete: cell.incomplete,
              },
            ]),
          ),
          preselection: VERDICT_LABEL[pre.verdict],
          selection: VERDICT_LABEL[sel.verdict],
          desirableScore:
            [
              score(pre) && `Pre ${score(pre)}`,
              score(sel) && `Sel ${score(sel)}`,
            ]
              .filter(Boolean)
              .join(' · ') || null,
        };
      }),
      adjustments: selected.flatMap((r) =>
        Object.entries(r.results).flatMap(([id, cell]) =>
          cell.override
            ? [
                {
                  farm: detail.get(r.farmId)?.name ?? r.farmId,
                  criterion: criterionName.get(id) ?? id,
                  auto: cell.auto,
                  override: cell.override.status,
                  reason: cell.override.reason,
                  user: cell.override.updatedBy,
                  date: cell.override.updatedAt,
                  stale: cell.override.stale,
                },
              ]
            : [],
        ),
      ),
      meta: { user: actor.email, filters },
    };
    input.rows.sort((a, b) => a.name.localeCompare(b.name));

    const buffer = Buffer.from(
      await buildCriteriaWorkbook(input).xlsx.writeBuffer(),
    );
    await this.logs.save(
      this.logs.create({
        userId: actor.userId,
        userEmail: actor.email,
        exportType: 'selection_criteria',
        filters,
        farmIds: ids,
        rowCount: ids.length,
        fileSha256: createHash('sha256').update(buffer).digest('hex'),
      }),
    );
    return { buffer, rowCount: ids.length };
  }
}

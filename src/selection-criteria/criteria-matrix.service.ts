import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { CoverageDataLoader } from '../coverage/coverage-data.loader';
import type { LoadedData, LoadedFarm } from '../coverage/coverage-data.loader';
import { isCountableSurvey } from '../coverage/coverage-calculator';
import type { ScopeLevel, SurveyInput } from '../coverage/coverage-calculator';
import {
  evaluateCondition,
  evaluateCriterion,
  isOverrideStale,
  outOfScope,
  summarizePhase,
} from './criteria-evaluator';
import type {
  Answer,
  CriterionStatus,
  EvalCondition,
  EvalCriterion,
  PhaseSummary,
  Tri,
} from './criteria-evaluator';
import { hasAnswer, pickVisitAnswer } from './visit-answer';
import { fieldAnswer, recordFieldDef } from './record-fields';
import type { RecordData, RecordFieldDef } from './record-fields';
import {
  MIN_CELL_SIZE,
  MIN_SAMPLE_THRESHOLD,
} from '../dashboard/dashboard-privacy.config';
import { SelectionCriteriaService } from './selection-criteria.service';
import type {
  ConditionView,
  CriterionView,
  QuestionRef,
} from './selection-criteria.service';

// Spec 113 — matriz finca × criterio. Lee todo, evalúa con funciones puras y
// no persiste nada (C20). Resolución de unidades y encuestas:
//
//   - Nivel de la condición = alcance del instrumento de su primera pregunta
//     (sin alcance → `farm`, con aviso). Atribución e inferencias como la
//     cobertura del 98 (`computeFarmCoverage`).
//   - Por unidad se usa la encuesta contable MÁS RECIENTE de los instrumentos
//     de la condición (D113-8). Si esa no respondió, se usa otra de la misma
//     visita (hasta 2 h antes, D114-5) que sí lo hiciera; si ninguna, la
//     unidad queda sin información.

export interface UnitDetail {
  unitType: ScopeLevel;
  /** farmerId, farmId o farmCropId según el nivel. */
  unitId: string;
  label: string;
  surveyId: string | null;
  surveyDate: string | null;
  /** Valor respondido, legible. Solo para la web; el MCP no lo expone. */
  value: string | null;
  /** Spec 115: `record` = valor de la ficha; se omite en las unidades de encuesta. */
  source?: 'record';
  result: Exclude<Tri, 'no_aplica'>;
  inferred?: boolean;
  /** Spec 114: se usó otra encuesta de la misma visita. */
  sameVisit?: boolean;
}

export interface ConditionDetail {
  conditionId: string;
  result: Tri;
  warnings: string[];
  surveyIds: string[];
  units: UnitDetail[];
}

export interface OverrideView {
  status: CriterionStatus;
  reason: string;
  version: number;
  autoStatusAtOverride: CriterionStatus;
  criterionVersion: number;
  stale: boolean;
  updatedBy: string;
  updatedAt: Date;
}

export interface MatrixCell {
  auto: CriterionStatus;
  override: OverrideView | null;
  effective: CriterionStatus;
  incomplete: boolean;
  warnings: string[];
  conditions: ConditionDetail[];
}

export interface MatrixRow {
  farmId: string;
  results: Record<string, MatrixCell>;
  summary: { preselection: PhaseSummary; selection: PhaseSummary };
}

export interface CriteriaMatrix {
  criteria: CriterionView[];
  rows: MatrixRow[];
  computedAt: string;
  /** D116-11: umbrales del dashboard, para que el MCP no los copie a mano. */
  privacy: { minCellSize: number; minSampleThreshold: number };
}

const PRIVACY = {
  minCellSize: MIN_CELL_SIZE,
  minSampleThreshold: MIN_SAMPLE_THRESHOLD,
};

interface ResponseRow {
  survey_id: string;
  question_id: string;
  option_id: string | null;
  numeric_value: number | null;
  boolean_value: boolean | null;
  text_value: string | null;
}

interface Context {
  data: LoadedData;
  criteria: CriterionView[];
  /** surveyId → questionId → filas de respuesta. */
  responses: Map<string, Map<string, ResponseRow[]>>;
  attachments: Map<string, number>;
  optionText: Map<string, string>;
  overrides: Map<string, RawOverride>;
  /** Spec 115: datos de la ficha, solo los que algún criterio usa. */
  farmArea: Map<string, number | null>;
  farmAltitude: Map<string, number | null>;
  farmerAge: Map<string, number | null>;
}

interface RawOverride {
  farm_id: string;
  criterion_id: string;
  status: CriterionStatus;
  reason: string;
  version: number;
  auto_status_at_override: CriterionStatus;
  criterion_version: number;
  updated_by_name: string | null;
  updated_at: Date;
}

const byNewest = (a: SurveyInput, b: SurveyInput) =>
  b.createdAt.localeCompare(a.createdAt);

@Injectable()
export class CriteriaMatrixService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly loader: CoverageDataLoader,
    private readonly criteriaService: SelectionCriteriaService,
  ) {}

  async matrix(): Promise<CriteriaMatrix> {
    const ctx = await this.context();
    return {
      criteria: ctx.criteria,
      rows: ctx.data.farms.map((farm) => this.row(farm, ctx)),
      computedAt: new Date().toISOString(),
      privacy: { ...PRIVACY },
    };
  }

  async farm(farmId: string): Promise<CriteriaMatrix & { row: MatrixRow }> {
    const ctx = await this.context();
    const farm = ctx.data.farms.find((f) => f.farmId === farmId);
    if (!farm) throw new NotFoundException('Farm not found');
    const row = this.row(farm, ctx);
    return {
      criteria: ctx.criteria,
      rows: [row],
      row,
      computedAt: new Date().toISOString(),
      privacy: { ...PRIVACY },
    };
  }

  /**
   * Resultado automático de un criterio (también archivado) sobre una finca,
   * para el ajuste manual. `null` si la finca no existe.
   */
  async autoStatus(
    farmId: string,
    criterionId: string,
  ): Promise<{ auto: CriterionStatus; criterionVersion: number } | null> {
    const ctx = await this.context({ criterionIds: [criterionId] });
    const farm = ctx.data.farms.find((f) => f.farmId === farmId);
    const criterion = ctx.criteria.find((c) => c.criterionId === criterionId);
    if (!farm || !criterion) return null;
    return {
      auto: this.evaluate(farm, criterion, ctx).status,
      // Versión de la definición: archivar o restaurar no desactualiza ajustes.
      criterionVersion: criterion.definitionVersion,
    };
  }

  /**
   * D115-12: con API key, los criterios sensibles no traen el detalle por
   * unidad (nombre del productor y valor); con sesión no cambia.
   */
  redactSensitive<T extends CriteriaMatrix>(m: T): T {
    const sensitive = new Set(
      m.criteria.filter((c) => c.isSensitive).map((c) => c.criterionId),
    );
    if (sensitive.size === 0) return m;
    const redactRow = (row: MatrixRow): MatrixRow => ({
      ...row,
      results: Object.fromEntries(
        Object.entries(row.results).map(([id, cell]) => [
          id,
          sensitive.has(id)
            ? {
                ...cell,
                conditions: cell.conditions.map((c) => ({
                  ...c,
                  surveyIds: [],
                  units: [],
                })),
              }
            : cell,
        ]),
      ),
    });
    const out = { ...m, rows: m.rows.map(redactRow) } as T & {
      row?: MatrixRow;
    };
    if ('row' in m)
      out.row = redactRow((m as unknown as { row: MatrixRow }).row);
    return out;
  }

  /** Resumen para `farm_selection_events.criteria_snapshot` (spec 99, C14). */
  async snapshot(farmId: string): Promise<unknown> {
    const { row, criteria } = await this.farm(farmId);
    return {
      computedAt: new Date().toISOString(),
      criteria: criteria.map((c) => {
        const cell = row.results[c.criterionId];
        return {
          criterionId: c.criterionId,
          name: c.name,
          version: c.definitionVersion,
          phase: c.phase,
          kind: c.kind,
          weight: c.weight,
          auto: cell.auto,
          override: cell.override
            ? { status: cell.override.status, stale: cell.override.stale }
            : null,
          effective: cell.effective,
        };
      }),
      summary: row.summary,
    };
  }

  // ── Carga ────────────────────────────────────────────────────────────────

  private async context(
    opts: { criterionIds?: string[] } = {},
  ): Promise<Context> {
    const [data, criteria] = await Promise.all([
      this.loader.load(),
      opts.criterionIds
        ? this.criteriaService.load({
            ids: opts.criterionIds,
            includeArchived: true,
          })
        : this.criteriaService.load(),
    ]);

    const questions = criteria.flatMap((c) =>
      c.conditions.flatMap((k) => k.questions),
    );
    const questionIds = [...new Set(questions.map((q) => q.questionId))];
    const instrumentIds = new Set(questions.map((q) => q.instrumentId));
    // Solo las encuestas contables de los instrumentos referidos.
    const surveyIds = [
      ...new Set(
        data.surveys
          .filter(
            (s) => instrumentIds.has(s.instrumentId) && isCountableSurvey(s),
          )
          .map((s) => s.surveyId),
      ),
    ];

    const q = <T>(sql: string, params: unknown[]) =>
      this.dataSource.query<T[]>(sql, params);
    const hasWork = questionIds.length > 0 && surveyIds.length > 0;
    // Spec 115: área, altitud y edad se leen aparte, solo si algún criterio los usa.
    const usedFields = new Set(
      criteria.flatMap((c) =>
        c.conditions.flatMap((k) => (k.field ? [k.field] : [])),
      ),
    );
    const numberMap = async (sql: string, wanted: boolean) =>
      new Map<string, number | null>(
        wanted
          ? (await q<{ id: string; n: number | null }>(sql, [])).map((r) => [
              r.id,
              r.n,
            ])
          : [],
      );
    const [farmArea, farmAltitude, farmerAge] = await Promise.all([
      numberMap(
        `SELECT farm_id AS id, area::float8 AS n FROM farms`,
        usedFields.has('farm.area'),
      ),
      numberMap(
        `SELECT farm_id AS id, altitude::float8 AS n FROM farms`,
        usedFields.has('farm.altitude'),
      ),
      numberMap(
        `SELECT id, age::float8 AS n FROM farmers`,
        usedFields.has('farmer.age'),
      ),
    ]);

    const [responseRows, attachmentRows, optionRows, overrideRows] =
      await Promise.all([
        hasWork
          ? q<ResponseRow>(
              `SELECT survey_id, question_id, option_id, numeric_value,
                      boolean_value, text_value
                 FROM responses
                WHERE survey_id = ANY($1::uuid[]) AND question_id = ANY($2::uuid[])`,
              [surveyIds, questionIds],
            )
          : Promise.resolve([] as ResponseRow[]),
        hasWork
          ? q<{ survey_id: string; question_id: string; n: number }>(
              `SELECT survey_id, question_id, count(*)::int AS n FROM media_attachments
                WHERE survey_id = ANY($1::uuid[]) AND question_id = ANY($2::uuid[])
                GROUP BY 1, 2`,
              [surveyIds, questionIds],
            )
          : Promise.resolve([]),
        questionIds.length
          ? q<{ option_id: string; text: string }>(
              `SELECT option_id, text FROM options_question
                WHERE question_id = ANY($1::uuid[])`,
              [questionIds],
            )
          : Promise.resolve([]),
        criteria.length
          ? q<RawOverride>(
              `SELECT o.farm_id, o.criterion_id, o.status, o.reason, o.version,
                      o.auto_status_at_override, o.criterion_version,
                      o.updated_at AT TIME ZONE 'UTC' AS updated_at,
                      NULLIF(concat_ws(' ', u.name, u.last_name), '') AS updated_by_name
                 FROM farm_criterion_overrides o
                 LEFT JOIN users u ON u.user_id = o.updated_by
                WHERE o.criterion_id = ANY($1::uuid[])`,
              [criteria.map((c) => c.criterionId)],
            )
          : Promise.resolve([]),
      ]);

    const responses = new Map<string, Map<string, ResponseRow[]>>();
    for (const r of responseRows) {
      const m = responses.get(r.survey_id) ?? new Map<string, ResponseRow[]>();
      m.set(r.question_id, [...(m.get(r.question_id) ?? []), r]);
      responses.set(r.survey_id, m);
    }
    return {
      farmArea,
      farmAltitude,
      farmerAge,
      data,
      criteria,
      responses,
      attachments: new Map(
        attachmentRows.map((a) => [`${a.survey_id}|${a.question_id}`, a.n]),
      ),
      optionText: new Map(optionRows.map((o) => [o.option_id, o.text])),
      overrides: new Map(
        overrideRows.map((o) => [`${o.farm_id}|${o.criterion_id}`, o]),
      ),
    };
  }

  // ── Evaluación ───────────────────────────────────────────────────────────

  private row(farm: LoadedFarm, ctx: Context): MatrixRow {
    const results: Record<string, MatrixCell> = {};
    for (const criterion of ctx.criteria) {
      const evaluated = this.evaluate(farm, criterion, ctx);
      const raw = ctx.overrides.get(`${farm.farmId}|${criterion.criterionId}`);
      const override: OverrideView | null = raw
        ? {
            status: raw.status,
            reason: raw.reason,
            version: raw.version,
            autoStatusAtOverride: raw.auto_status_at_override,
            criterionVersion: raw.criterion_version,
            stale: isOverrideStale(
              {
                autoStatusAtOverride: raw.auto_status_at_override,
                criterionVersion: raw.criterion_version,
              },
              {
                autoStatus: evaluated.status,
                criterionVersion: criterion.definitionVersion,
              },
            ),
            updatedBy: raw.updated_by_name ?? 'Desconocido',
            updatedAt: raw.updated_at,
          }
        : null;
      results[criterion.criterionId] = {
        auto: evaluated.status,
        override,
        effective: override?.status ?? evaluated.status,
        incomplete: evaluated.incomplete,
        warnings: evaluated.warnings,
        conditions: evaluated.details,
      };
    }
    const phase = (p: CriterionView['phase']) =>
      summarizePhase(
        ctx.criteria
          .filter((c) => c.phase === p && !c.archived)
          .map((c) => ({
            criterion: c,
            effective: results[c.criterionId].effective,
          })),
      );
    return {
      farmId: farm.farmId,
      results,
      summary: {
        preselection: phase('preselection'),
        selection: phase('selection'),
      },
    };
  }

  private evaluate(farm: LoadedFarm, criterion: CriterionView, ctx: Context) {
    const unitsByCondition: Record<string, (Answer | null)[]> = {};
    const unitDetails = new Map<string, UnitDetail[]>();
    const extraWarnings = new Map<string, string[]>();

    for (const condition of criterion.conditions) {
      const resolved = this.resolveUnits(farm, criterion, condition, ctx);
      unitsByCondition[condition.conditionId] = resolved.map((u) => u.answer);
      unitDetails.set(
        condition.conditionId,
        resolved.map((u) => u.detail),
      );
      const warnings = [...condition.warnings];
      if (resolved.some((u) => u.detail.inferred)) warnings.push('inferido');
      if (resolved.some((u) => u.detail.sameVisit)) {
        warnings.push('misma_visita');
      }
      extraWarnings.set(condition.conditionId, warnings);
    }

    const evalCriterion: EvalCriterion = {
      criterionId: criterion.criterionId,
      phase: criterion.phase,
      kind: criterion.kind,
      weight: criterion.weight,
      combination: criterion.combination,
      departmentIds: criterion.departmentIds,
      cropIds: criterion.cropIds,
      conditions: criterion.conditions.map(toEvalCondition),
    };
    const scope = {
      departmentId: farm.department?.departmentId ?? null,
      cropIds: farm.crops.map((c) => c.cropId),
    };
    const result = evaluateCriterion(evalCriterion, scope, unitsByCondition);
    // Fuera de ámbito no se muestran unidades: no se evaluaron.
    const scoped = outOfScope(evalCriterion, scope) !== null;
    const details: ConditionDetail[] = result.conditions.map((c) => {
      const units = scoped ? [] : (unitDetails.get(c.conditionId) ?? []);
      return {
        conditionId: c.conditionId,
        result: c.result,
        warnings: [
          ...new Set([
            ...c.warnings,
            // Fuera de ámbito no se evaluó ninguna unidad: sin avisos de resolución.
            ...(extraWarnings.get(c.conditionId) ?? []).filter(
              (w) => !scoped || (w !== 'misma_visita' && w !== 'inferido'),
            ),
          ]),
        ],
        surveyIds: [
          ...new Set(units.flatMap((u) => (u.surveyId ? [u.surveyId] : []))),
        ],
        units,
      };
    });
    return {
      status: result.status,
      incomplete: result.incomplete,
      warnings: result.warnings,
      details,
    };
  }

  /** Unidades de la finca para una condición, con la respuesta ya resuelta. */
  private resolveUnits(
    farm: LoadedFarm,
    criterion: CriterionView,
    condition: ConditionView,
    ctx: Context,
  ): { answer: Answer | null; detail: UnitDetail }[] {
    if (condition.source === 'field') {
      return this.resolveFieldUnits(farm, condition, ctx);
    }
    const first: QuestionRef | undefined = condition.questions[0];
    if (!first) return [];
    const level: ScopeLevel = first.scopeLevel ?? 'farm';
    const instrumentIds = new Set(
      condition.questions.map((q) => q.instrumentId),
    );
    const instrumentCrops = new Set(
      condition.questions.flatMap((q) => q.instrumentCropIds),
    );
    const anyCropInstrument = condition.questions.some(
      (q) => q.instrumentCropIds.length === 0,
    );
    const questionIds = condition.questions.map((q) => q.questionId);

    const candidates = ctx.data.surveys
      .filter((s) => instrumentIds.has(s.instrumentId) && isCountableSurvey(s))
      .sort(byNewest);
    // Una encuesta con varios instrumentos de la condición aparece repetida.
    const dedupe = (xs: SurveyInput[]) => {
      const seen = new Set<string>();
      return xs.filter((s) => !seen.has(s.surveyId) && seen.add(s.surveyId));
    };

    const build = (
      unitType: ScopeLevel,
      unitId: string,
      label: string,
      surveys: SurveyInput[],
      isInferred: (s: SurveyInput) => boolean,
    ) => {
      const picked = pickVisitAnswer(surveys, (surveyId) =>
        this.answer(surveyId, questionIds, condition, ctx),
      );
      const survey = picked?.survey;
      const answer = picked?.answer ?? null;
      const unitResult = evaluateUnit(condition, answer);
      return {
        answer,
        detail: {
          unitType,
          unitId,
          label,
          surveyId: survey?.surveyId ?? null,
          surveyDate: survey?.createdAt ?? null,
          value: answer ? this.display(answer, condition, ctx) : null,
          result: unitResult,
          ...(survey && isInferred(survey) ? { inferred: true } : {}),
          ...(picked?.sameVisit ? { sameVisit: true } : {}),
        } satisfies UnitDetail,
      };
    };

    if (level === 'farmer') {
      return farm.farmers.map((p) =>
        build(
          'farmer',
          p.farmerId,
          p.name,
          candidates.filter((s) => s.farmerId === p.farmerId),
          () => false,
        ),
      );
    }

    // Encuestas atribuibles a la finca, directas o por inferencia (spec 98).
    const farmSurveys = dedupe(
      candidates.filter(
        (s) =>
          s.farmId === farm.farmId ||
          (s.farmId === null &&
            s.farmerId !== null &&
            farm.input.farmerIds.includes(s.farmerId) &&
            ctx.data.farmerFarmCounts[s.farmerId] === 1),
      ),
    );

    if (level === 'farm') {
      return [
        build(
          'farm',
          farm.farmId,
          farm.farmName,
          farmSurveys,
          (s) => s.farmId === null,
        ),
      ];
    }

    // farm_crop: cultivos aplicables al instrumento Y al criterio.
    const forInstrument = farm.crops.filter(
      (c) => anyCropInstrument || instrumentCrops.has(c.cropId),
    );
    const applicable = forInstrument.filter(
      (c) =>
        criterion.cropIds.length === 0 || criterion.cropIds.includes(c.cropId),
    );
    return applicable.map((crop) =>
      // Encuestas del cultivo, directas o inferidas: sin cultivo en la
      // encuesta se infiere si el instrumento aplica a uno solo. `farmSurveys`
      // ya viene de la más nueva a la más vieja.
      build(
        'farm_crop',
        crop.farmCropId,
        crop.name,
        farmSurveys.filter(
          (s) =>
            s.farmCropId === crop.farmCropId ||
            (s.farmCropId === null && forInstrument.length === 1),
        ),
        (s) => s.farmCropId === null || s.farmId === null,
      ),
    );
  }

  /** Spec 115: unidades de una condición sobre un campo de la ficha. */
  private resolveFieldUnits(
    farm: LoadedFarm,
    condition: ConditionView,
    ctx: Context,
  ): { answer: Answer | null; detail: UnitDetail }[] {
    const def = recordFieldDef(condition.field ?? '');
    if (!def) return [];
    const base: RecordData = {
      departmentId: farm.department?.departmentId ?? null,
      townId: farm.town?.townId ?? null,
      cropIds: farm.crops.map((c) => c.cropId),
      area: ctx.farmArea.get(farm.farmId) ?? null,
      altitude: ctx.farmAltitude.get(farm.farmId) ?? null,
      age: null,
    };
    // Sin ningún valor vigente: toda unidad queda sin información, aunque
    // `not_in` o `excludes_all` con una lista vacía darían «Cumple».
    const noValues =
      def.catalog !== null && condition.catalogValues.length === 0;
    const unit = (
      unitType: ScopeLevel,
      unitId: string,
      label: string,
      record: RecordData,
    ) => {
      const answer = noValues ? null : fieldAnswer(def.field, record);
      return {
        answer,
        detail: {
          unitType,
          unitId,
          label,
          surveyId: null,
          surveyDate: null,
          source: 'record' as const,
          value: this.recordValue(def, farm, record),
          result: evaluateUnit(condition, answer),
        } satisfies UnitDetail,
      };
    };
    if (def.level === 'farmer') {
      return farm.farmers.map((p) =>
        unit('farmer', p.farmerId, p.name, {
          ...base,
          age: ctx.farmerAge.get(p.farmerId) ?? null,
        }),
      );
    }
    return [unit('farm', farm.farmId, farm.farmName, base)];
  }

  private recordValue(
    def: RecordFieldDef,
    farm: LoadedFarm,
    record: RecordData,
  ): string | null {
    switch (def.field) {
      case 'farm.department':
        return farm.department?.name ?? null;
      case 'farm.town':
        return farm.town?.name ?? null;
      case 'farm.crops':
        return farm.crops.length
          ? farm.crops
              .map((c) => c.name)
              .sort((a, b) => a.localeCompare(b, 'es'))
              .join(', ')
          : null;
      case 'farm.area':
        return fieldNumber(record.area, def.unit);
      case 'farm.altitude':
        return fieldNumber(record.altitude, def.unit);
      default:
        return fieldNumber(record.age, def.unit);
    }
  }

  /** Respuesta de la primera pregunta equivalente que respondió (D114-6), o `null`. */
  private answer(
    surveyId: string,
    questionIds: string[],
    condition: ConditionView,
    ctx: Context,
  ): Answer | null {
    const bySurvey = ctx.responses.get(surveyId);
    for (const questionId of questionIds) {
      const rows = bySurvey?.get(questionId) ?? [];
      const attachments = ctx.attachments.get(`${surveyId}|${questionId}`) ?? 0;
      if (rows.length === 0 && attachments === 0) continue;
      const numeric = rows.find((r) => r.numeric_value !== null)?.numeric_value;
      const bool = rows.find((r) => r.boolean_value !== null)?.boolean_value;
      const optionIds = rows.flatMap((r) => (r.option_id ? [r.option_id] : []));
      const isUnit = condition.questionType === 'numeric_with_unit';
      const unitOptionId = isUnit ? (optionIds[0] ?? null) : null;
      const answer: Answer = {
        optionIds: isUnit ? [] : optionIds,
        numericValue: numeric ?? null,
        unitOptionId,
        unitText: unitOptionId
          ? (ctx.optionText.get(unitOptionId) ?? null)
          : null,
        booleanValue: bool ?? null,
        textValue:
          rows
            .map((r) => r.text_value)
            .filter((t): t is string => !!t)
            .join('; ') || null,
        attachmentCount: attachments,
      };
      // D114-6: una fila sin el dato que el operador necesita no responde.
      if (hasAnswer(toEvalCondition(condition), answer)) return answer;
    }
    return null;
  }

  private display(
    a: Answer,
    condition: ConditionView,
    ctx: Context,
  ): string | null {
    if ((a.attachmentCount ?? 0) > 0) {
      return `${a.attachmentCount} adjunto${a.attachmentCount === 1 ? '' : 's'}`;
    }
    if (condition.questionType === 'numeric_with_unit') {
      const unit = a.unitOptionId ? ctx.optionText.get(a.unitOptionId) : null;
      return a.numericValue !== null && a.numericValue !== undefined
        ? `${a.numericValue}${unit ? ` ${unit}` : ''}`
        : null;
    }
    if (a.optionIds?.length) {
      const texts = a.optionIds.map((o) => ctx.optionText.get(o) ?? '¿opción?');
      return a.textValue
        ? `${texts.join('; ')} (${a.textValue})`
        : texts.join('; ');
    }
    if (a.numericValue !== null && a.numericValue !== undefined) {
      return String(a.numericValue);
    }
    if (a.booleanValue !== null && a.booleanValue !== undefined) {
      return a.booleanValue ? 'Sí' : 'No';
    }
    if (a.textValue) {
      return a.textValue.length > 120
        ? `${a.textValue.slice(0, 117)}…`
        : a.textValue;
    }
    return null;
  }
}

function fieldNumber(n: number | null, unit: string | null): string | null {
  return n === null || n === undefined ? null : `${n}${unit ? ` ${unit}` : ''}`;
}

/** Resultado de una sola unidad (para el detalle por condición). */
function evaluateUnit(
  condition: ConditionView,
  answer: Answer | null,
): Exclude<Tri, 'no_aplica'> {
  const { result } = evaluateCondition(toEvalCondition(condition), [answer]);
  return result === 'no_aplica' ? 'sin_informacion' : result;
}

/** Opción inexistente: se ignora, con aviso (ya en `condition.warnings`). */
function toEvalCondition(c: ConditionView): EvalCondition {
  return {
    conditionId: c.conditionId,
    questionType: c.questionType,
    operator: c.operator,
    optionIds:
      c.source === 'field'
        ? c.catalogValues.map((v) => v.id)
        : c.options.map((o) => o.optionId),
    unitOptionIds: c.unitOptions.map((o) => o.optionId),
    unitTexts: c.unitOptions.map((o) => o.text),
    value: c.value,
    valueTo: c.valueTo,
    quantifier: c.quantifier,
  };
}

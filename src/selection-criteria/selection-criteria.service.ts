import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { ScopeLevel } from '../coverage/coverage-calculator';
import {
  NUMERIC_OPERATORS,
  OPTION_OPERATORS,
  operatorsFor,
} from './criteria-evaluator';
import type {
  CriterionConditionDto,
  CriterionDefinitionDto,
  UpdateCriterionDto,
} from './dto/criterion.dto';
import type {
  ConditionQuantifier,
  ConditionSource,
  CriterionCombination,
  CriterionKind,
  CriterionPhase,
  CriterionWeight,
} from './entities/selection-criterion.entity';
import {
  RECORD_FIELDS,
  operatorsForField,
  recordFieldDef,
} from './record-fields';
import type { RecordFieldCatalog } from './record-fields';
import { resolveUserName } from './user-name';

/** Tabla y columnas de cada catálogo de la ficha (spec 115). */
export const CATALOG_TABLES: Record<
  RecordFieldCatalog,
  { table: string; id: string }
> = {
  department: { table: 'departments', id: 'department_id' },
  town: { table: 'towns', id: 'town_id' },
  crop: { table: 'types_of_crops', id: 'crop_id' },
};

// Spec 113 — catálogo de criterios: definición, validación por tipo de
// pregunta, versiones con revisión inalterable, archivar y restaurar. No hay
// borrado. Los resultados se calculan al leer (`criteria-matrix.service.ts`).

export interface Actor {
  userId: string | null;
}

export interface QuestionRef {
  questionId: string;
  text: string;
  typeName: string;
  sectionName: string | null;
  instrumentId: string;
  instrumentName: string;
  instrumentCode: string | null;
  /** `null` = instrumento sin alcance declarado: se evalúa como `farm`, con aviso. */
  scopeLevel: ScopeLevel | null;
  /** Cultivos del instrumento (vacío = todos). */
  instrumentCropIds: string[];
  coverageGroup: string | null;
  archived: boolean;
  isSensitive: boolean;
  isSelectionCriteria: boolean;
  sectionId: string;
  /** Opciones vigentes de la pregunta (para reabrir el editor). */
  questionOptions: { optionId: string; text: string; isOther: boolean }[];
}

export interface OptionRef {
  optionId: string;
  text: string;
  questionId: string;
}

export interface ConditionView {
  conditionId: string;
  /** Spec 115: `question` (respuestas) o `field` (ficha). */
  source: ConditionSource;
  field: string | null;
  fieldLabel: string | null;
  catalogIds: string[];
  /** Valores de catálogo que todavía existen. */
  catalogValues: { id: string; name: string }[];
  operator: string;
  optionIds: string[];
  unitOptionIds: string[];
  value: number | null;
  valueTo: number | null;
  quantifier: ConditionQuantifier;
  sortOrder: number;
  /** Tipo común de las preguntas de la condición. */
  questionType: string;
  questions: QuestionRef[];
  /** Opciones esperadas que todavía existen, con su texto. */
  options: OptionRef[];
  unitOptions: OptionRef[];
  warnings: string[];
}

export interface CriterionView {
  criterionId: string;
  name: string;
  description: string | null;
  phase: CriterionPhase;
  kind: CriterionKind;
  weight: CriterionWeight;
  combination: CriterionCombination;
  sortOrder: number;
  /** Control de edición y clave de revisión (sube también al archivar/restaurar). */
  version: number;
  /** Versión de la definición: contra ella se marca un ajuste desactualizado. */
  definitionVersion: number;
  archived: boolean;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  departmentIds: string[];
  departments: { departmentId: string; name: string }[];
  cropIds: string[];
  crops: { cropId: string; name: string }[];
  /** Alguna de sus preguntas es sensible, o usa un campo personal de la ficha (D113-6, D115-6). */
  isSensitive: boolean;
  warnings: string[];
  conditions: ConditionView[];
}

/** Procedencia de una revisión publicada desde un borrador (D116-8). */
export interface DraftSource {
  draftId: string;
  origin: 'user' | 'api_key';
  authorName: string;
}

export interface RevisionView {
  version: number;
  definition: unknown;
  userName: string;
  createdAt: Date;
}

/** `DataSource` o `EntityManager`: lo que se necesita para consultar. */
export type Db = DataSource | EntityManager;

/** Condición sin resolver: la de una fila o la de un borrador. */
export interface RawCondition {
  conditionId: string;
  source: ConditionSource;
  field: string | null;
  catalogIds: string[];
  operator: string;
  optionIds: string[];
  unitOptionIds: string[];
  value: number | null;
  valueTo: number | null;
  quantifier: ConditionQuantifier;
  sortOrder: number;
  questionIds: string[];
}

export interface NormalizedCondition {
  source: ConditionSource;
  field: string | null;
  catalogIds: string[];
  questionIds: string[];
  operator: string;
  optionIds: string[];
  unitOptionIds: string[];
  value: number | null;
  valueTo: number | null;
  quantifier: ConditionQuantifier;
}

/** Definición que guarda un borrador: la normalizada, sin `sortOrder` (D116-4). */
export type DraftDefinition = Omit<NormalizedDefinition, 'sortOrder'>;

export interface NormalizedDefinition {
  name: string;
  description: string | null;
  phase: CriterionPhase;
  kind: CriterionKind;
  weight: CriterionWeight;
  combination: CriterionCombination;
  sortOrder: number | undefined;
  departmentIds: string[];
  cropIds: string[];
  conditions: NormalizedCondition[];
}

const uniq = <T>(xs: T[]) => [...new Set(xs)];

@Injectable()
export class SelectionCriteriaService {
  constructor(private readonly dataSource: DataSource) {}

  // ── Lectura ──────────────────────────────────────────────────────────────

  async list(includeArchived = false): Promise<CriterionView[]> {
    return this.load({ includeArchived });
  }

  async get(
    criterionId: string,
    db: Db = this.dataSource,
  ): Promise<CriterionView> {
    const [view] = await this.load(
      { ids: [criterionId], includeArchived: true },
      db,
    );
    if (!view) throw new NotFoundException('Criterio no encontrado');
    return view;
  }

  /** Spec 115: catálogo de campos de la ficha con operadores y valores. */
  async fields(): Promise<
    {
      field: string;
      label: string;
      level: 'farm' | 'farmer';
      type: string;
      unit: string | null;
      operators: string[];
      isSensitive: boolean;
      values: { id: string; name: string; group: string | null }[] | null;
    }[]
  > {
    const q = <T>(sql: string) => this.dataSource.query<T[]>(sql);
    const [departments, towns, crops] = await Promise.all([
      q<{ id: string; name: string }>(
        `SELECT department_id AS id, name FROM departments ORDER BY name`,
      ),
      q<{ id: string; name: string; group: string }>(
        `SELECT t.town_id AS id, t.name, d.name AS "group"
           FROM towns t JOIN departments d ON d.department_id = t.department_id
          ORDER BY d.name, t.name`,
      ),
      q<{ id: string; name: string }>(
        `SELECT crop_id AS id, name FROM types_of_crops ORDER BY name`,
      ),
    ]);
    const values = {
      department: departments.map((d) => ({ ...d, group: null })),
      town: towns,
      crop: crops.map((c) => ({ ...c, group: null })),
    };
    return RECORD_FIELDS.map((f) => ({
      field: f.field,
      label: f.label,
      level: f.level,
      type: f.type,
      unit: f.unit,
      operators: operatorsForField(f.field),
      isSensitive: f.isSensitive,
      values: f.catalog ? values[f.catalog] : null,
    }));
  }

  async revisions(criterionId: string): Promise<RevisionView[]> {
    await this.get(criterionId);
    return this.dataSource.query<RevisionView[]>(
      `SELECT version, definition, user_name AS "userName", created_at AT TIME ZONE 'UTC' AS "createdAt"
         FROM selection_criterion_revisions
        WHERE criterion_id = $1
        ORDER BY version DESC`,
      [criterionId],
    );
  }

  /** Criterios con condiciones, preguntas, ámbito y avisos. Orden: `sort_order`, nombre. */
  async load(
    filter: { ids?: string[]; includeArchived?: boolean } = {},
    db: Db = this.dataSource,
  ): Promise<CriterionView[]> {
    const q = <T>(sql: string, params: unknown[] = []) =>
      db.query<T[]>(sql, params);
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.ids) {
      params.push(filter.ids);
      where.push(`criterion_id = ANY($${params.length}::uuid[])`);
    }
    if (!filter.includeArchived) where.push('archived_at IS NULL');

    const rows = await q<{
      criterion_id: string;
      name: string;
      description: string | null;
      phase: CriterionPhase;
      kind: CriterionKind;
      weight: CriterionWeight;
      combination: CriterionCombination;
      sort_order: number;
      version: number;
      definition_version: number;
      ever_sensitive: boolean;
      archived_at: Date | null;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT criterion_id, name, description, phase, kind, weight, combination,
              sort_order, version, definition_version, ever_sensitive,
              archived_at AT TIME ZONE 'UTC' AS archived_at,
              created_at AT TIME ZONE 'UTC' AS created_at,
              updated_at AT TIME ZONE 'UTC' AS updated_at
         FROM selection_criteria
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY sort_order, name`,
      params,
    );
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.criterion_id);

    const [departments, crops, conditions, pairs] = await Promise.all([
      q<{ criterion_id: string; department_id: string; name: string }>(
        `SELECT cd.criterion_id, d.department_id, d.name
           FROM selection_criterion_departments cd
           JOIN departments d ON d.department_id = cd.department_id
          WHERE cd.criterion_id = ANY($1::uuid[])
          ORDER BY d.name`,
        [ids],
      ),
      q<{ criterion_id: string; crop_id: string; name: string }>(
        `SELECT cc.criterion_id, c.crop_id, c.name
           FROM selection_criterion_crops cc
           JOIN types_of_crops c ON c.crop_id = cc.crop_id
          WHERE cc.criterion_id = ANY($1::uuid[])
          ORDER BY c.name`,
        [ids],
      ),
      q<{
        condition_id: string;
        criterion_id: string;
        source: ConditionSource;
        field: string | null;
        catalog_ids: string[];
        operator: string;
        option_ids: string[];
        unit_option_ids: string[];
        value: number | null;
        value_to: number | null;
        quantifier: ConditionQuantifier;
        sort_order: number;
      }>(
        `SELECT condition_id, criterion_id, source, field, catalog_ids,
                operator, option_ids, unit_option_ids,
                value, value_to, quantifier, sort_order
           FROM selection_criterion_conditions
          WHERE criterion_id = ANY($1::uuid[])
          ORDER BY sort_order, condition_id`,
        [ids],
      ),
      q<{ condition_id: string; question_id: string }>(
        `SELECT cq.condition_id, cq.question_id
           FROM selection_criterion_condition_questions cq
           JOIN selection_criterion_conditions c ON c.condition_id = cq.condition_id
          WHERE c.criterion_id = ANY($1::uuid[])
          ORDER BY cq.sort_order`,
        [ids],
      ),
    ]);

    const questionIdsOf = new Map<string, string[]>();
    for (const p of pairs) {
      questionIdsOf.set(p.condition_id, [
        ...(questionIdsOf.get(p.condition_id) ?? []),
        p.question_id,
      ]);
    }
    const views = await this.resolveConditions(
      db,
      conditions.map((c) => ({
        conditionId: c.condition_id,
        source: c.source,
        field: c.field,
        catalogIds: c.catalog_ids,
        operator: c.operator,
        optionIds: c.option_ids,
        unitOptionIds: c.unit_option_ids,
        value: c.value,
        valueTo: c.value_to,
        quantifier: c.quantifier,
        sortOrder: c.sort_order,
        questionIds: questionIdsOf.get(c.condition_id) ?? [],
      })),
    );
    const criterionOf = new Map(
      conditions.map((c) => [c.condition_id, c.criterion_id]),
    );
    const conditionsByCriterion = new Map<string, ConditionView[]>();
    for (const view of views) {
      const criterionId = criterionOf.get(view.conditionId)!;
      conditionsByCriterion.set(criterionId, [
        ...(conditionsByCriterion.get(criterionId) ?? []),
        view,
      ]);
    }

    const group = <T extends { criterion_id: string }>(xs: T[]) => {
      const m = new Map<string, T[]>();
      for (const x of xs)
        m.set(x.criterion_id, [...(m.get(x.criterion_id) ?? []), x]);
      return m;
    };
    const deptBy = group(departments);
    const cropBy = group(crops);

    return rows.map((r) => {
      const conds = conditionsByCriterion.get(r.criterion_id) ?? [];
      const depts = deptBy.get(r.criterion_id) ?? [];
      const cs = cropBy.get(r.criterion_id) ?? [];
      return {
        criterionId: r.criterion_id,
        name: r.name,
        description: r.description,
        phase: r.phase,
        kind: r.kind,
        weight: r.weight,
        combination: r.combination,
        sortOrder: r.sort_order,
        version: r.version,
        definitionVersion: r.definition_version,
        archived: r.archived_at !== null,
        archivedAt: r.archived_at,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        departmentIds: depts.map((d) => d.department_id),
        departments: depts.map((d) => ({
          departmentId: d.department_id,
          name: d.name,
        })),
        cropIds: cs.map((c) => c.crop_id),
        crops: cs.map((c) => ({ cropId: c.crop_id, name: c.name })),
        // D116-9: sensible si la definición actual lo es o alguna vez lo fue.
        isSensitive:
          r.ever_sensitive ||
          conds.some(
            (c) =>
              c.questions.some((x) => x.isSensitive) ||
              (c.field !== null && !!recordFieldDef(c.field)?.isSensitive),
          ),
        warnings: uniq(conds.flatMap((c) => c.warnings)),
        conditions: conds,
      };
    });
  }

  /**
   * Condiciones con nombres, preguntas, opciones y avisos. La usan `load` (las
   * de los criterios) y los borradores (la definición todavía sin publicar).
   */
  async resolveConditions(
    db: Db,
    raws: RawCondition[],
  ): Promise<ConditionView[]> {
    if (raws.length === 0) return [];
    const q = <T>(sql: string, params: unknown[] = []) =>
      db.query<T[]>(sql, params);

    const questionIds = uniq(raws.flatMap((c) => c.questionIds));
    const questions = questionIds.length
      ? await q<{
          question_id: string;
          text: string;
          type_name: string;
          section_name: string | null;
          instrument_id: string;
          instrument_name: string;
          instrument_code: string | null;
          scope_level: ScopeLevel | null;
          instrument_crop_ids: string[] | null;
          coverage_group: string | null;
          archived_at: Date | null;
          is_sensitive: boolean;
          is_selection_criteria: boolean;
          section_id: string;
          question_options:
            | { optionId: string; text: string; isOther: boolean }[]
            | null;
        }>(
          `SELECT q.question_id, q.text, t.name AS type_name,
                  s.section_id,
                  (SELECT json_agg(json_build_object('optionId', o.option_id,
                            'text', o.text, 'isOther', COALESCE(o.is_other, false))
                            ORDER BY o.value NULLS LAST, o.text)
                     FROM options_question o
                    WHERE o.question_id = q.question_id AND o.archived_at IS NULL)
                    AS question_options,
                  s.name AS section_name, i.instrument_id, i.name AS instrument_name,
                  i.code AS instrument_code, i.scope_level, i.coverage_group,
                  (SELECT array_agg(ic.crop_id) FROM instruments_crops ic
                    WHERE ic.instrument_id = i.instrument_id) AS instrument_crop_ids,
                  q.archived_at, q.is_sensitive, q.is_selection_criteria
             FROM questions q
             JOIN types_of_questions t ON t.type_id = q.type_id
             JOIN sections s ON s.section_id = q.section_id
             JOIN instruments i ON i.instrument_id = s.instrument_id
            WHERE q.question_id = ANY($1::uuid[])`,
          [questionIds],
        )
      : [];
    const questionById = new Map<string, QuestionRef>(
      questions.map((r) => [
        r.question_id,
        {
          questionId: r.question_id,
          text: r.text,
          typeName: r.type_name,
          sectionName: r.section_name,
          instrumentId: r.instrument_id,
          instrumentName: r.instrument_name,
          instrumentCode: r.instrument_code,
          scopeLevel: r.scope_level,
          instrumentCropIds: r.instrument_crop_ids ?? [],
          coverageGroup: r.coverage_group,
          archived: r.archived_at !== null,
          isSensitive: r.is_sensitive,
          isSelectionCriteria: r.is_selection_criteria,
          sectionId: r.section_id,
          questionOptions: r.question_options ?? [],
        },
      ]),
    );

    // Valores de catálogo de las condiciones de campo (spec 115).
    const catalogName = new Map<string, string>();
    for (const catalog of Object.keys(CATALOG_TABLES) as RecordFieldCatalog[]) {
      const wanted = uniq(
        raws
          .filter(
            (c) =>
              c.source === 'field' &&
              recordFieldDef(c.field ?? '')?.catalog === catalog,
          )
          .flatMap((c) => c.catalogIds),
      );
      if (wanted.length === 0) continue;
      const { table, id } = CATALOG_TABLES[catalog];
      const found = await q<{ id: string; name: string }>(
        `SELECT ${id} AS id, name FROM ${table} WHERE ${id} = ANY($1::uuid[])`,
        [wanted],
      );
      for (const f of found) catalogName.set(f.id, f.name);
    }

    const optionIds = uniq(
      raws.flatMap((c) => [...c.optionIds, ...c.unitOptionIds]),
    );
    const options = optionIds.length
      ? await q<{
          option_id: string;
          text: string;
          question_id: string;
          archived: boolean;
        }>(
          `SELECT option_id, text, question_id, archived_at IS NOT NULL AS archived
             FROM options_question
            WHERE option_id = ANY($1::uuid[])`,
          [optionIds],
        )
      : [];
    const archivedOptions = new Set(
      options.filter((o) => o.archived).map((o) => o.option_id),
    );
    const optionById = new Map(
      options.map((o) => [
        o.option_id,
        { optionId: o.option_id, text: o.text, questionId: o.question_id },
      ]),
    );

    return raws.map((c) => {
      const qs = c.questionIds.flatMap((id) => {
        const found = questionById.get(id);
        return found ? [found] : [];
      });
      const warnings = new Set<string>();
      if (qs.some((x) => x.archived)) warnings.add('pregunta_archivada');
      if (qs.some((x) => x.scopeLevel === null)) {
        warnings.add('instrumento_sin_alcance');
      }
      const resolve = (list: string[]) =>
        list.flatMap((id) => {
          const o = optionById.get(id);
          if (!o) warnings.add('opcion_inexistente');
          else if (archivedOptions.has(id)) warnings.add('opcion_archivada');
          return o ? [o] : [];
        });
      const def = c.source === 'field' ? recordFieldDef(c.field ?? '') : null;
      const catalogValues = c.catalogIds.flatMap((id) =>
        catalogName.has(id) ? [{ id, name: catalogName.get(id)! }] : [],
      );
      if (c.source === 'field' && catalogValues.length < c.catalogIds.length) {
        warnings.add('valor_inexistente');
      }
      const view: ConditionView = {
        conditionId: c.conditionId,
        source: c.source,
        field: c.field,
        fieldLabel: def?.label ?? null,
        catalogIds: c.catalogIds,
        catalogValues,
        operator: c.operator,
        optionIds: c.optionIds,
        unitOptionIds: c.unitOptionIds,
        value: c.value,
        valueTo: c.valueTo,
        quantifier: c.quantifier,
        sortOrder: c.sortOrder,
        questionType: def ? def.type : (qs[0]?.typeName ?? 'unknown'),
        questions: qs,
        options: resolve(c.optionIds),
        unitOptions: resolve(c.unitOptionIds),
        warnings: [],
      };
      view.warnings = [...warnings];
      return view;
    });
  }

  // ── Escritura ────────────────────────────────────────────────────────────

  async create(
    dto: CriterionDefinitionDto,
    actor: Actor,
  ): Promise<CriterionView> {
    const def = await this.validate(dto);
    const userName = await resolveUserName(this.dataSource, actor.userId);
    const criterionId = await this.dataSource.transaction((m) =>
      this.insertCriterion(m, def, actor, userName, null),
    );
    return this.get(criterionId);
  }

  async update(
    criterionId: string,
    dto: UpdateCriterionDto,
    actor: Actor,
  ): Promise<CriterionView> {
    const kept = await this.keptSets(this.dataSource, criterionId);
    const def = await this.validate(dto, kept.options, kept.catalog);
    const userName = await resolveUserName(this.dataSource, actor.userId);
    await this.dataSource.transaction((m) =>
      this.replaceCriterion(
        m,
        criterionId,
        def,
        dto.expectedVersion,
        actor,
        userName,
        null,
      ),
    );
    return this.get(criterionId);
  }

  /**
   * Opciones y valores de catálogo que el criterio ya usaba: siguen valiendo
   * aunque se hayan archivado o borrado después; si no, ningún `PUT` sobre él
   * pasaría la validación.
   */
  async keptSets(
    db: Db,
    criterionId: string,
  ): Promise<{ options: Set<string>; catalog: Set<string> }> {
    const [previous, previousCatalog] = await Promise.all([
      db.query<{ id: string }[]>(
        `SELECT DISTINCT unnest(option_ids || unit_option_ids) AS id
           FROM selection_criterion_conditions WHERE criterion_id = $1`,
        [criterionId],
      ),
      db.query<{ id: string }[]>(
        `SELECT DISTINCT unnest(catalog_ids) AS id
           FROM selection_criterion_conditions WHERE criterion_id = $1`,
        [criterionId],
      ),
    ]);
    return {
      options: new Set(previous.map((r) => r.id)),
      catalog: new Set(previousCatalog.map((r) => r.id)),
    };
  }

  /** Inserta el criterio (versión 1) y su revisión; devuelve su id. */
  async insertCriterion(
    m: EntityManager,
    def: NormalizedDefinition,
    actor: Actor,
    userName: string,
    draft: DraftSource | null,
  ): Promise<string> {
    const sortOrder =
      def.sortOrder ??
      (
        await m.query<{ n: number }[]>(
          `SELECT COALESCE(max(sort_order), 0) + 1 AS n FROM selection_criteria`,
        )
      )[0].n;
    const sensitive = await this.definitionSensitive(m, def);
    const [row] = await m.query<{ criterion_id: string }[]>(
      `INSERT INTO selection_criteria
         (name, description, phase, kind, weight, combination, sort_order,
          version, created_by, updated_by, ever_sensitive)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 1, $8, $8, $9)
       RETURNING criterion_id`,
      [
        def.name,
        def.description,
        def.phase,
        def.kind,
        def.weight,
        def.combination,
        sortOrder,
        actor.userId,
        sensitive,
      ],
    );
    await this.writeChildren(m, row.criterion_id, def);
    await this.writeRevision(m, row.criterion_id, 1, actor, userName, draft);
    return row.criterion_id;
  }

  /**
   * Reemplaza la definición (sube versión y definición). La marca
   * `ever_sensitive` se enciende si la definición anterior **o** la nueva es
   * sensible, y la anterior se lee antes de borrar las condiciones (D116-9).
   */
  async replaceCriterion(
    m: EntityManager,
    criterionId: string,
    def: NormalizedDefinition,
    expectedVersion: number,
    actor: Actor,
    userName: string,
    draft: DraftSource | null,
  ): Promise<void> {
    const version = await this.lockVersion(m, criterionId);
    if (version !== expectedVersion) {
      throw new ConflictException(
        'El criterio cambió mientras se editaba. Recarga y vuelve a intentar.',
      );
    }
    const sensitive =
      (await this.storedSensitive(m, criterionId)) ||
      (await this.definitionSensitive(m, def));
    await m.query(
      `UPDATE selection_criteria
          SET name = $2, description = $3, phase = $4, kind = $5, weight = $6,
              combination = $7, sort_order = COALESCE($8, sort_order),
              version = version + 1, definition_version = definition_version + 1,
              ever_sensitive = ever_sensitive OR $10,
              updated_by = $9, updated_at = now()
        WHERE criterion_id = $1`,
      [
        criterionId,
        def.name,
        def.description,
        def.phase,
        def.kind,
        def.weight,
        def.combination,
        def.sortOrder ?? null,
        actor.userId,
        sensitive,
      ],
    );
    await m.query(
      `DELETE FROM selection_criterion_conditions WHERE criterion_id = $1`,
      [criterionId],
    );
    await m.query(
      `DELETE FROM selection_criterion_departments WHERE criterion_id = $1`,
      [criterionId],
    );
    await m.query(
      `DELETE FROM selection_criterion_crops WHERE criterion_id = $1`,
      [criterionId],
    );
    await this.writeChildren(m, criterionId, def);
    await this.writeRevision(
      m,
      criterionId,
      version + 1,
      actor,
      userName,
      draft,
    );
  }

  /** ¿La definición normalizada usa un dato sensible (pregunta o campo)? */
  async definitionSensitive(
    db: Db,
    def: NormalizedDefinition,
  ): Promise<boolean> {
    if (
      def.conditions.some(
        (c) => c.field !== null && !!recordFieldDef(c.field)?.isSensitive,
      )
    ) {
      return true;
    }
    const questionIds = uniq(def.conditions.flatMap((c) => c.questionIds));
    if (questionIds.length === 0) return false;
    const rows = await db.query<{ n: number }[]>(
      `SELECT 1 AS n FROM questions
        WHERE question_id = ANY($1::uuid[]) AND is_sensitive LIMIT 1`,
      [questionIds],
    );
    return rows.length > 0;
  }

  /** ¿Lo que el criterio tiene guardado hoy usa un dato sensible? */
  async storedSensitive(db: Db, criterionId: string): Promise<boolean> {
    const fields = await db.query<{ field: string }[]>(
      `SELECT field FROM selection_criterion_conditions
        WHERE criterion_id = $1 AND source = 'field'`,
      [criterionId],
    );
    if (fields.some((f) => recordFieldDef(f.field)?.isSensitive)) return true;
    const rows = await db.query<{ n: number }[]>(
      `SELECT 1 AS n
         FROM selection_criterion_condition_questions cq
         JOIN selection_criterion_conditions c ON c.condition_id = cq.condition_id
         JOIN questions q ON q.question_id = cq.question_id
        WHERE c.criterion_id = $1 AND q.is_sensitive LIMIT 1`,
      [criterionId],
    );
    return rows.length > 0;
  }

  /**
   * Reordena: `sort_order` = posición en la lista. No sube la versión ni deja
   * revisión (el orden no cambia la evaluación) y no desactualiza ajustes.
   */
  async reorder(
    criterionIds: string[],
    actor: Actor,
  ): Promise<CriterionView[]> {
    const ids = uniq(criterionIds);
    if (ids.length !== criterionIds.length) {
      throw new BadRequestException('Hay criterios repetidos en el orden.');
    }
    await this.dataSource.transaction(async (m) => {
      const found = await m.query<{ criterion_id: string }[]>(
        `SELECT criterion_id FROM selection_criteria
          WHERE criterion_id = ANY($1::uuid[]) FOR UPDATE`,
        [ids],
      );
      if (found.length !== ids.length) {
        throw new BadRequestException('Algún criterio no existe.');
      }
      await m.query(
        `UPDATE selection_criteria c
            SET sort_order = o.ord, updated_by = $2
           FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, ord)
          WHERE c.criterion_id = o.id`,
        [ids, actor.userId],
      );
    });
    return this.list(true);
  }

  archive(criterionId: string, actor: Actor) {
    return this.setArchived(criterionId, true, actor);
  }

  restore(criterionId: string, actor: Actor) {
    return this.setArchived(criterionId, false, actor);
  }

  private async setArchived(
    criterionId: string,
    archived: boolean,
    actor: Actor,
  ): Promise<CriterionView> {
    const userName = await resolveUserName(this.dataSource, actor.userId);
    await this.dataSource.transaction(async (m) => {
      const version = await this.lockVersion(m, criterionId);
      const [current] = await m.query<{ archived: boolean }[]>(
        `SELECT archived_at IS NOT NULL AS archived FROM selection_criteria
          WHERE criterion_id = $1`,
        [criterionId],
      );
      // Ya está en ese estado: no sube la versión ni deja una revisión vacía.
      if (current?.archived === archived) return;
      await m.query(
        `UPDATE selection_criteria
            SET archived_at = ${archived ? 'now()' : 'NULL'},
                version = version + 1, updated_by = $2, updated_at = now()
          WHERE criterion_id = $1`,
        [criterionId, actor.userId],
      );
      await this.writeRevision(m, criterionId, version + 1, actor, userName);
    });
    return this.get(criterionId);
  }

  async lockVersion(m: EntityManager, criterionId: string) {
    const [row] = await m.query<{ version: number }[]>(
      `SELECT version FROM selection_criteria WHERE criterion_id = $1 FOR UPDATE`,
      [criterionId],
    );
    if (!row) throw new NotFoundException('Criterio no encontrado');
    return row.version;
  }

  private async writeChildren(
    m: EntityManager,
    criterionId: string,
    def: NormalizedDefinition,
  ) {
    if (def.departmentIds.length) {
      await m.query(
        `INSERT INTO selection_criterion_departments (criterion_id, department_id)
         SELECT $1, unnest($2::uuid[])`,
        [criterionId, def.departmentIds],
      );
    }
    if (def.cropIds.length) {
      await m.query(
        `INSERT INTO selection_criterion_crops (criterion_id, crop_id)
         SELECT $1, unnest($2::uuid[])`,
        [criterionId, def.cropIds],
      );
    }
    for (const [i, c] of def.conditions.entries()) {
      const [row] = await m.query<{ condition_id: string }[]>(
        `INSERT INTO selection_criterion_conditions
           (criterion_id, source, field, catalog_ids, operator, option_ids,
            unit_option_ids, value, value_to, quantifier, sort_order)
         VALUES ($1, $9, $10, $11::uuid[], $2, $3::uuid[], $4::uuid[], $5, $6, $7, $8)
         RETURNING condition_id`,
        [
          criterionId,
          c.operator,
          c.optionIds,
          c.unitOptionIds,
          c.value,
          c.valueTo,
          c.quantifier,
          i + 1,
          c.source,
          c.field,
          c.catalogIds,
        ],
      );
      if (c.source === 'field') continue;
      await m.query(
        `INSERT INTO selection_criterion_condition_questions
           (condition_id, question_id, sort_order)
         SELECT $1, q.id, q.ord FROM unnest($2::uuid[]) WITH ORDINALITY AS q(id, ord)`,
        [row.condition_id, c.questionIds],
      );
    }
  }

  /** Revisión con la definición completa tal como quedó (inalterable). */
  private async writeRevision(
    m: EntityManager,
    criterionId: string,
    version: number,
    actor: Actor,
    userName: string,
    draft: DraftSource | null = null,
  ) {
    const [c] = await m.query<
      {
        name: string;
        description: string | null;
        phase: string;
        kind: string;
        weight: string;
        combination: string;
        sort_order: number;
        archived_at: Date | null;
        definition_version: number;
      }[]
    >(
      `SELECT name, description, phase, kind, weight, combination, sort_order,
              archived_at, definition_version
         FROM selection_criteria WHERE criterion_id = $1`,
      [criterionId],
    );
    const scope = await m.query<
      { department_ids: string[]; crop_ids: string[] }[]
    >(
      `SELECT
         COALESCE((SELECT array_agg(department_id) FROM selection_criterion_departments
                    WHERE criterion_id = $1), '{}') AS department_ids,
         COALESCE((SELECT array_agg(crop_id) FROM selection_criterion_crops
                    WHERE criterion_id = $1), '{}') AS crop_ids`,
      [criterionId],
    );
    const conditions = await m.query<
      {
        source: string;
        field: string | null;
        catalog_ids: string[];
        operator: string;
        option_ids: string[];
        unit_option_ids: string[];
        value: number | null;
        value_to: number | null;
        quantifier: string;
        question_ids: string[];
      }[]
    >(
      `SELECT c.source, c.field, c.catalog_ids, c.operator, c.option_ids, c.unit_option_ids, c.value, c.value_to,
              c.quantifier,
              (SELECT array_agg(cq.question_id ORDER BY cq.sort_order)
                 FROM selection_criterion_condition_questions cq
                WHERE cq.condition_id = c.condition_id) AS question_ids
         FROM selection_criterion_conditions c
        WHERE c.criterion_id = $1
        ORDER BY c.sort_order`,
      [criterionId],
    );
    const definition = {
      definitionVersion: c.definition_version,
      name: c.name,
      description: c.description,
      phase: c.phase,
      kind: c.kind,
      weight: c.weight,
      combination: c.combination,
      sortOrder: c.sort_order,
      archived: c.archived_at !== null,
      departmentIds: scope[0].department_ids,
      cropIds: scope[0].crop_ids,
      // D116-8: de qué borrador salió; `null` en toda escritura directa.
      draft,
      conditions: conditions.map((x) => ({
        source: x.source,
        field: x.field,
        catalogIds: x.catalog_ids,
        questionIds: x.question_ids ?? [],
        operator: x.operator,
        optionIds: x.option_ids,
        unitOptionIds: x.unit_option_ids,
        value: x.value,
        valueTo: x.value_to,
        quantifier: x.quantifier,
      })),
    };
    await m.query(
      `INSERT INTO selection_criterion_revisions
         (criterion_id, version, definition, user_id, user_name)
       VALUES ($1, $2, $3::jsonb, $4, $5)`,
      [
        criterionId,
        version,
        JSON.stringify(definition),
        actor.userId,
        userName,
      ],
    );
  }

  // ── Validación ───────────────────────────────────────────────────────────

  /** Condición sobre un campo de la ficha (spec 115): lista cerrada, sin preguntas. */
  private validateFieldCondition(
    c: CriterionConditionDto,
    label: string,
    existingCatalog: Map<RecordFieldCatalog, Set<string>>,
    keptCatalogIds: Set<string>,
  ): NormalizedCondition {
    const bad = (message: string) => new BadRequestException(message);
    const def = c.field ? recordFieldDef(c.field) : undefined;
    if (!c.field) throw bad(`${label}: elige el campo de la ficha.`);
    if (!def) throw bad(`${label}: el campo «${c.field}» no existe.`);
    if (!operatorsForField(def.field).includes(c.operator)) {
      throw bad(
        `${label}: el operador «${c.operator}» no aplica al campo «${def.label}».`,
      );
    }
    if (
      (c.questionIds ?? []).length > 0 ||
      (c.optionIds ?? []).length > 0 ||
      (c.unitOptionIds ?? []).length > 0
    ) {
      throw bad(
        `${label}: una condición de campo no lleva preguntas, opciones ni unidades.`,
      );
    }
    const base = {
      source: 'field' as const,
      field: def.field,
      questionIds: [] as string[],
      operator: c.operator,
      optionIds: [] as string[],
      unitOptionIds: [] as string[],
      // A nivel finca la condición tiene una sola unidad: `any` (D115-2).
      quantifier:
        def.level === 'farm' ? ('any' as const) : (c.quantifier ?? 'any'),
    };
    if (def.catalog) {
      const wanted = uniq(c.catalogIds ?? []);
      if (wanted.length === 0) throw bad(`${label}: elige al menos un valor.`);
      const kept: string[] = [];
      for (const id of wanted) {
        if (existingCatalog.get(def.catalog)?.has(id)) kept.push(id);
        // Un valor que el criterio ya usaba y dejó de existir se descarta.
        else if (!keptCatalogIds.has(id)) {
          throw bad(`${label}: algún valor no existe en el catálogo.`);
        }
      }
      if (kept.length === 0) throw bad(`${label}: elige al menos un valor.`);
      return { ...base, catalogIds: kept, value: null, valueTo: null };
    }
    if ((c.catalogIds ?? []).length > 0) {
      throw bad(
        `${label}: el campo «${def.label}» no usa valores de catálogo.`,
      );
    }
    if (typeof c.value !== 'number' || !Number.isFinite(c.value)) {
      throw bad(`${label}: falta el valor numérico.`);
    }
    let valueTo: number | null = null;
    if (c.operator === 'between') {
      if (typeof c.valueTo !== 'number' || !Number.isFinite(c.valueTo)) {
        throw bad(`${label}: «entre» necesita el valor final.`);
      }
      if (c.value > c.valueTo) {
        throw bad(
          `${label}: en «entre», el valor inicial debe ser ≤ al final.`,
        );
      }
      valueTo = c.valueTo;
    }
    return { ...base, catalogIds: [], value: c.value, valueTo };
  }

  /** Reglas de "Operadores por tipo de pregunta" (C03). Lanza 400 con el motivo. */
  async validate(
    dto: CriterionDefinitionDto,
    keptOptionIds: Set<string> = new Set(),
    keptCatalogIds: Set<string> = new Set(),
    db: Db = this.dataSource,
  ): Promise<NormalizedDefinition> {
    const bad = (message: string) => new BadRequestException(message);
    if (dto.kind === 'exclusion' && dto.weight === 'desirable') {
      throw bad('Un criterio de exclusión siempre es obligatorio.');
    }

    const departmentIds = uniq(dto.departmentIds);
    const cropIds = uniq(dto.cropIds);
    if (departmentIds.length) {
      const found = await db.query<{ id: string }[]>(
        `SELECT department_id AS id FROM departments WHERE department_id = ANY($1::uuid[])`,
        [departmentIds],
      );
      if (found.length !== departmentIds.length) {
        throw bad('Algún departamento no existe.');
      }
    }
    if (cropIds.length) {
      const found = await db.query<{ id: string }[]>(
        `SELECT crop_id AS id FROM types_of_crops WHERE crop_id = ANY($1::uuid[])`,
        [cropIds],
      );
      if (found.length !== cropIds.length)
        throw bad('Algún cultivo no existe.');
    }

    const questionIds = uniq(
      dto.conditions.flatMap((c) =>
        (c.source ?? 'question') === 'question' ? (c.questionIds ?? []) : [],
      ),
    );
    const questions = await db.query<
      {
        question_id: string;
        type_name: string;
        scope_level: string;
        option_ids: string[] | null;
      }[]
    >(
      // Solo opciones vigentes: una archivada no se puede elegir de nuevo.
      // Sin alcance declarado el instrumento se evalúa como `farm`.
      `SELECT q.question_id, t.name AS type_name,
              COALESCE(i.scope_level, 'farm') AS scope_level,
              (SELECT array_agg(o.option_id) FROM options_question o
                WHERE o.question_id = q.question_id
                  AND (o.archived_at IS NULL OR o.option_id = ANY($2::uuid[])))
                AS option_ids
         FROM questions q
         JOIN types_of_questions t ON t.type_id = q.type_id
         JOIN sections s ON s.section_id = q.section_id
         JOIN instruments i ON i.instrument_id = s.instrument_id
        WHERE q.question_id = ANY($1::uuid[])`,
      [questionIds, [...keptOptionIds]],
    );
    const byId = new Map(questions.map((q) => [q.question_id, q]));

    // Existencia de los valores de catálogo de las condiciones de campo.
    const existingCatalog = new Map<RecordFieldCatalog, Set<string>>();
    for (const catalog of Object.keys(CATALOG_TABLES) as RecordFieldCatalog[]) {
      const wanted = uniq(
        dto.conditions.flatMap((c) =>
          c.source === 'field' &&
          recordFieldDef(c.field ?? '')?.catalog === catalog
            ? (c.catalogIds ?? [])
            : [],
        ),
      );
      if (wanted.length === 0) continue;
      const { table, id } = CATALOG_TABLES[catalog];
      const found = await db.query<{ id: string }[]>(
        `SELECT ${id} AS id FROM ${table} WHERE ${id} = ANY($1::uuid[])`,
        [wanted],
      );
      existingCatalog.set(catalog, new Set(found.map((f) => f.id)));
    }

    const conditions = dto.conditions.map((c: CriterionConditionDto, i) => {
      const label = `Condición ${i + 1}`;
      if (c.source === 'field') {
        return this.validateFieldCondition(
          c,
          label,
          existingCatalog,
          keptCatalogIds,
        );
      }
      if (c.field != null) {
        throw bad(`${label}: una condición de preguntas no lleva campo.`);
      }
      if ((c.catalogIds ?? []).length > 0) {
        throw bad(
          `${label}: una condición de preguntas no lleva valores de catálogo.`,
        );
      }
      if ((c.questionIds ?? []).length === 0) {
        throw bad(`${label}: elige al menos una pregunta.`);
      }
      const ids = uniq(c.questionIds ?? []);
      const qs = ids.map((id) => byId.get(id));
      if (qs.some((x) => !x)) throw bad(`${label}: alguna pregunta no existe.`);
      const types = uniq(qs.map((x) => x!.type_name));
      if (types.length > 1) {
        throw bad(
          `${label}: las preguntas equivalentes deben ser del mismo tipo (${types.join(', ')}).`,
        );
      }
      // Todas en el mismo nivel: la condición se evalúa con un solo alcance.
      const scopes = uniq(qs.map((x) => x!.scope_level));
      if (scopes.length > 1) {
        throw bad(
          `${label}: las preguntas equivalentes deben ser de instrumentos con el mismo alcance (productor, finca o cultivo).`,
        );
      }
      const type = types[0];
      if (!operatorsFor(type).includes(c.operator)) {
        throw bad(
          `${label}: el operador «${c.operator}» no aplica a preguntas de tipo ${type}.`,
        );
      }
      const ownOptions = new Set(qs.flatMap((x) => x!.option_ids ?? []));

      let optionIds: string[] = [];
      if (OPTION_OPERATORS.includes(c.operator)) {
        optionIds = uniq(c.optionIds ?? []);
        if (optionIds.length === 0)
          throw bad(`${label}: elige al menos una opción.`);
        if (optionIds.some((o) => !ownOptions.has(o))) {
          throw bad(
            `${label}: alguna opción no pertenece a las preguntas de la condición o está archivada.`,
          );
        }
      } else if ((c.optionIds ?? []).length > 0) {
        throw bad(`${label}: el operador «${c.operator}» no usa opciones.`);
      }

      let value: number | null = null;
      let valueTo: number | null = null;
      let unitOptionIds: string[] = [];
      if (NUMERIC_OPERATORS.includes(c.operator)) {
        if (typeof c.value !== 'number' || !Number.isFinite(c.value)) {
          throw bad(`${label}: falta el valor numérico.`);
        }
        value = c.value;
        if (c.operator === 'between') {
          if (typeof c.valueTo !== 'number' || !Number.isFinite(c.valueTo)) {
            throw bad(`${label}: «entre» necesita el valor final.`);
          }
          if (c.value > c.valueTo) {
            throw bad(
              `${label}: en «entre», el valor inicial debe ser ≤ al final.`,
            );
          }
          valueTo = c.valueTo;
        }
        if (type === 'numeric_with_unit') {
          unitOptionIds = uniq(c.unitOptionIds ?? []);
          if (unitOptionIds.length === 0) {
            throw bad(`${label}: elige la unidad aceptada.`);
          }
          if (unitOptionIds.some((o) => !ownOptions.has(o))) {
            throw bad(
              `${label}: alguna unidad no pertenece a las preguntas de la condición.`,
            );
          }
        }
      }

      return {
        source: 'question' as const,
        field: null,
        catalogIds: [],
        questionIds: ids,
        operator: c.operator,
        optionIds,
        unitOptionIds,
        value,
        valueTo,
        quantifier: c.quantifier ?? 'any',
      };
    });

    return {
      name: dto.name,
      description: dto.description?.trim() ? dto.description : null,
      phase: dto.phase,
      kind: dto.kind,
      weight: dto.weight,
      combination: dto.combination ?? 'all',
      sortOrder: dto.sortOrder,
      departmentIds,
      cropIds,
      conditions,
    };
  }
}

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type {
  CreateDraftDto,
  CriterionDefinitionDto,
  UpdateDraftDto,
} from './dto/criterion.dto';
import type {
  DraftOrigin,
  DraftStatus,
} from './entities/selection-criterion-draft.entity';
import { recordFieldDef } from './record-fields';
import { SelectionCriteriaService } from './selection-criteria.service';
import type {
  Actor,
  ConditionView,
  CriterionView,
  DraftDefinition,
  NormalizedDefinition,
  RawCondition,
} from './selection-criteria.service';
import { resolveUserName } from './user-name';

// Spec 116 — borradores de criterios. Un borrador vive en su propia tabla: los
// criterios, la matriz, el Excel y el snapshot del 99 no la leen, así que no
// puede afectar la evaluación (D116-1). Publicar es una sola transacción.

/** Tope de borradores abiertos de origen `api_key` (D116-5). */
export const MAX_OPEN_API_KEY_DRAFTS = 20;
const CLOSED_LIST_LIMIT = 100;

export interface DraftRequester {
  actor: Actor;
  origin: DraftOrigin;
}

export interface DraftView {
  draftId: string;
  criterionId: string | null;
  criterionName: string | null;
  baseVersion: number | null;
  definition: DraftDefinition;
  note: string | null;
  status: DraftStatus;
  origin: DraftOrigin;
  version: number;
  authorName: string;
  createdAt: Date;
  updatedAt: Date;
  closedByName: string | null;
  closedAt: Date | null;
  stale: boolean;
  problem: string | null;
  isSensitive: boolean;
  resolved: {
    departments: { departmentId: string; name: string }[];
    crops: { cropId: string; name: string }[];
    conditions: ConditionView[];
  };
}

interface DraftRow {
  draft_id: string;
  criterion_id: string | null;
  base_version: number | null;
  definition: DraftDefinition;
  note: string | null;
  status: DraftStatus;
  origin: DraftOrigin;
  version: number;
  author_id: string | null;
  author_name: string;
  created_at: Date;
  updated_at: Date;
  closed_by_name: string | null;
  closed_at: Date | null;
  criterion_name: string | null;
  criterion_version: number | null;
  criterion_archived: boolean | null;
  ever_sensitive: boolean | null;
}

const SELECT_DRAFTS = `
  SELECT d.draft_id, d.criterion_id, d.base_version, d.definition, d.note,
         d.status, d.origin, d.version, d.author_id, d.author_name,
         d.created_at AT TIME ZONE 'UTC' AS created_at,
         d.updated_at AT TIME ZONE 'UTC' AS updated_at,
         d.closed_by_name, d.closed_at AT TIME ZONE 'UTC' AS closed_at,
         c.name AS criterion_name, c.version AS criterion_version,
         c.archived_at IS NOT NULL AS criterion_archived, c.ever_sensitive
    FROM selection_criterion_drafts d
    LEFT JOIN selection_criteria c ON c.criterion_id = d.criterion_id`;

const uniq = <T>(xs: T[]) => [...new Set(xs)];

/** Orden y forma fijos: sirve para guardar y para comparar definiciones. */
export function toStored(def: DraftDefinition): DraftDefinition {
  return {
    name: def.name,
    description: def.description ?? null,
    phase: def.phase,
    kind: def.kind,
    weight: def.weight,
    combination: def.combination,
    departmentIds: def.departmentIds,
    cropIds: def.cropIds,
    conditions: def.conditions.map((c) => ({
      source: c.source,
      field: c.field ?? null,
      catalogIds: c.catalogIds ?? [],
      questionIds: c.questionIds ?? [],
      operator: c.operator,
      optionIds: c.optionIds ?? [],
      unitOptionIds: c.unitOptionIds ?? [],
      value: c.value ?? null,
      valueTo: c.valueTo ?? null,
      quantifier: c.quantifier,
    })),
  };
}

const OPEN_DRAFT_INDEX = 'UQ_selection_criterion_drafts_open';

/** Choque con el índice de «un borrador abierto por criterio» (y no otro). */
const isOpenDraftConflict = (e: unknown) => {
  const err = e as {
    code?: string;
    constraint?: string;
    driverError?: { code?: string; constraint?: string };
  };
  const code = err.code ?? err.driverError?.code;
  const constraint = err.constraint ?? err.driverError?.constraint;
  return code === '23505' && constraint === OPEN_DRAFT_INDEX;
};

const errorMessage = (e: BadRequestException): string => {
  const body = e.getResponse();
  const message =
    typeof body === 'string' ? body : (body as { message?: unknown }).message;
  return Array.isArray(message) ? message.join(' ') : String(message);
};

@Injectable()
export class CriterionDraftsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly criteria: SelectionCriteriaService,
  ) {}

  // ── Lectura ──────────────────────────────────────────────────────────────

  async list(status: DraftStatus = 'open'): Promise<DraftView[]> {
    const rows = await this.dataSource.query<DraftRow[]>(
      `${SELECT_DRAFTS}
        WHERE d.status = $1
        ORDER BY d.created_at DESC
        ${status === 'open' ? '' : `LIMIT ${CLOSED_LIST_LIMIT}`}`,
      [status],
    );
    return this.toViews(this.dataSource, rows);
  }

  async get(draftId: string, db: DataSource | EntityManager = this.dataSource) {
    const rows = await db.query<DraftRow[]>(
      `${SELECT_DRAFTS} WHERE d.draft_id = $1`,
      [draftId],
    );
    if (rows.length === 0)
      throw new NotFoundException('Borrador no encontrado');
    return (await this.toViews(db, rows))[0];
  }

  // ── Escritura ────────────────────────────────────────────────────────────

  async create(dto: CreateDraftDto, who: DraftRequester): Promise<DraftView> {
    const userName = await resolveUserName(this.dataSource, who.actor.userId);
    let draftId: string;
    try {
      draftId = await this.dataSource.transaction(async (m) => {
        if (who.origin === 'api_key') {
          // Serializa las altas del agente: sin esto, dos simultáneas pueden
          // contar 19 y dejar 21 abiertos.
          await m.query(
            `SELECT pg_advisory_xact_lock(hashtext('spec116_api_key_drafts'))`,
          );
          const [{ n }] = await m.query<{ n: number }[]>(
            `SELECT count(*)::int AS n FROM selection_criterion_drafts
              WHERE status = 'open' AND origin = 'api_key'`,
          );
          if (n >= MAX_OPEN_API_KEY_DRAFTS) {
            throw new ConflictException(
              `Hay ${MAX_OPEN_API_KEY_DRAFTS} borradores abiertos propuestos por el agente. Una persona debe publicar o descartar alguno antes de proponer más.`,
            );
          }
        }
        let baseVersion: number | null = null;
        let kept = {
          options: new Set<string>(),
          catalog: new Set<string>(),
        };
        if (dto.criterionId) {
          const [c] = await m.query<{ version: number; archived: boolean }[]>(
            `SELECT version, archived_at IS NOT NULL AS archived
               FROM selection_criteria WHERE criterion_id = $1 FOR SHARE`,
            [dto.criterionId],
          );
          if (!c) throw new NotFoundException('Criterio no encontrado');
          if (c.archived) {
            throw new ConflictException(
              'El criterio está archivado: restáuralo antes de proponer cambios.',
            );
          }
          baseVersion = c.version;
          kept = await this.criteria.keptSets(m, dto.criterionId);
        }
        const def = await this.criteria.validate(
          dto.definition as CriterionDefinitionDto,
          kept.options,
          kept.catalog,
          m,
        );
        const [row] = await m.query<{ draft_id: string }[]>(
          `INSERT INTO selection_criterion_drafts
             (criterion_id, base_version, definition, note, status, origin,
              version, author_id, author_name)
           VALUES ($1, $2, $3::jsonb, $4, 'open', $5, 1, $6, $7)
           RETURNING draft_id`,
          [
            dto.criterionId ?? null,
            baseVersion,
            JSON.stringify(this.stored(def)),
            dto.note?.trim() ? dto.note : null,
            who.origin,
            who.actor.userId,
            userName,
          ],
        );
        return row.draft_id;
      });
    } catch (e) {
      if (isOpenDraftConflict(e)) {
        throw new ConflictException(
          'Ese criterio ya tiene un borrador abierto. Revísalo, publícalo o descártalo primero.',
        );
      }
      throw e;
    }
    return this.get(draftId);
  }

  async update(
    draftId: string,
    dto: UpdateDraftDto,
    who: DraftRequester,
  ): Promise<DraftView> {
    const userName = await resolveUserName(this.dataSource, who.actor.userId);
    await this.dataSource.transaction(async (m) => {
      const draft = await this.lock(m, draftId);
      // El 403 por origen va antes que cualquier 409 (D116-6).
      if (who.origin === 'api_key' && draft.origin === 'user') {
        throw new ForbiddenException(
          'Este borrador lo editó una persona: el agente ya no puede modificarlo.',
        );
      }
      this.assertOpen(draft, dto.expectedVersion);
      if (draft.criterion_id) {
        await this.assertCurrent(m, draft);
      }
      const kept = draft.criterion_id
        ? await this.criteria.keptSets(m, draft.criterion_id)
        : { options: new Set<string>(), catalog: new Set<string>() };
      const def = await this.criteria.validate(
        dto.definition as CriterionDefinitionDto,
        kept.options,
        kept.catalog,
        m,
      );
      const keepNote = dto.note === undefined;
      await m.query(
        `UPDATE selection_criterion_drafts
            SET definition = $2::jsonb,
                note = CASE WHEN $3 THEN note ELSE $4 END,
                -- D116-6: si una persona lo edita, pasa a user.
                origin = CASE WHEN $5 = 'user' THEN 'user' ELSE origin END,
                author_id = $6, author_name = $7,
                version = version + 1, updated_at = now()
          WHERE draft_id = $1`,
        [
          draftId,
          JSON.stringify(this.stored(def)),
          keepNote,
          dto.note?.trim() ? dto.note : null,
          who.origin,
          who.actor.userId,
          userName,
        ],
      );
    });
    return this.get(draftId);
  }

  /** Publica exactamente lo que la persona vio, en una sola transacción. */
  async publish(
    draftId: string,
    expectedVersion: number,
    actor: Actor,
  ): Promise<CriterionView> {
    const userName = await resolveUserName(this.dataSource, actor.userId);
    const criterionId = await this.dataSource.transaction(async (m) => {
      const draft = await this.lock(m, draftId);
      this.assertOpen(draft, expectedVersion);
      let kept = { options: new Set<string>(), catalog: new Set<string>() };
      if (draft.criterion_id) {
        await this.assertCurrent(m, draft, true);
        kept = await this.criteria.keptSets(m, draft.criterion_id);
      }
      const problem = await this.problemOf(m, draft.definition, kept);
      if (problem.error) throw new BadRequestException(problem.error);
      const def = problem.def!;
      const source = {
        draftId,
        origin: draft.origin,
        authorName: draft.author_name,
      };
      let id: string;
      if (draft.criterion_id) {
        id = draft.criterion_id;
        await this.criteria.replaceCriterion(
          m,
          id,
          def,
          draft.base_version!,
          actor,
          userName,
          source,
        );
      } else {
        id = await this.criteria.insertCriterion(
          m,
          def,
          actor,
          userName,
          source,
        );
      }
      await m.query(
        `UPDATE selection_criterion_drafts
            SET status = 'published', criterion_id = $2,
                base_version = COALESCE(base_version, 0),
                closed_by = $3, closed_by_name = $4, closed_at = now(),
                updated_at = now()
          WHERE draft_id = $1`,
        [draftId, id, actor.userId, userName],
      );
      return id;
    });
    // La vista se lee después del commit.
    return this.criteria.get(criterionId);
  }

  async discard(
    draftId: string,
    expectedVersion: number,
    actor: Actor,
  ): Promise<DraftView> {
    const userName = await resolveUserName(this.dataSource, actor.userId);
    await this.dataSource.transaction(async (m) => {
      const draft = await this.lock(m, draftId);
      this.assertOpen(draft, expectedVersion);
      await m.query(
        `UPDATE selection_criterion_drafts
            SET status = 'discarded', closed_by = $2, closed_by_name = $3,
                closed_at = now(), updated_at = now()
          WHERE draft_id = $1`,
        [draftId, actor.userId, userName],
      );
    });
    return this.get(draftId);
  }

  // ── Piezas ───────────────────────────────────────────────────────────────

  private stored(def: NormalizedDefinition): DraftDefinition {
    const { sortOrder: _sortOrder, ...rest } = def;
    void _sortOrder;
    return toStored(rest);
  }

  private async lock(m: EntityManager, draftId: string) {
    const [row] = await m.query<
      {
        draft_id: string;
        criterion_id: string | null;
        base_version: number | null;
        definition: DraftDefinition;
        status: DraftStatus;
        origin: DraftOrigin;
        version: number;
        author_name: string;
      }[]
    >(
      `SELECT draft_id, criterion_id, base_version, definition, status, origin,
              version, author_name
         FROM selection_criterion_drafts WHERE draft_id = $1 FOR UPDATE`,
      [draftId],
    );
    if (!row) throw new NotFoundException('Borrador no encontrado');
    return row;
  }

  private assertOpen(
    draft: { status: DraftStatus; version: number },
    expectedVersion: number,
  ) {
    if (draft.status !== 'open') {
      throw new ConflictException('El borrador ya está cerrado.');
    }
    if (draft.version !== expectedVersion) {
      throw new ConflictException(
        'El borrador cambió mientras se revisaba. Recarga y vuelve a intentar.',
      );
    }
  }

  /** El criterio sigue en la versión base y sin archivar (D116-4). */
  private async assertCurrent(
    m: EntityManager,
    draft: { criterion_id: string | null; base_version: number | null },
    lockCriterion = false,
  ) {
    const [c] = await m.query<{ version: number; archived: boolean }[]>(
      `SELECT version, archived_at IS NOT NULL AS archived
         FROM selection_criteria WHERE criterion_id = $1
         ${lockCriterion ? 'FOR UPDATE' : ''}`,
      [draft.criterion_id],
    );
    if (!c) throw new NotFoundException('Criterio no encontrado');
    if (c.archived || c.version !== draft.base_version) {
      throw new ConflictException(
        'El criterio cambió o se archivó después de escribir el borrador. Descártalo y vuelve a proponerlo.',
      );
    }
  }

  /**
   * Revalida la definición guardada. `error` dice por qué hoy no se podría
   * publicar (sin citar textos de preguntas); `def` es la normalizada.
   */
  private async problemOf(
    db: DataSource | EntityManager,
    stored: DraftDefinition,
    kept: { options: Set<string>; catalog: Set<string> },
  ): Promise<{ error: string | null; def: NormalizedDefinition | null }> {
    try {
      const def = await this.criteria.validate(
        stored as unknown as CriterionDefinitionDto,
        kept.options,
        kept.catalog,
        db,
      );
      const same =
        JSON.stringify(toStored(stored)) === JSON.stringify(this.stored(def));
      if (!same) {
        return {
          error:
            'Al publicar, la definición cambiaría respecto de lo revisado (algún valor ya no existe). Descarta el borrador y vuelve a proponerlo.',
          def: null,
        };
      }
      return { error: null, def };
    } catch (e) {
      if (e instanceof BadRequestException) {
        return { error: errorMessage(e), def: null };
      }
      throw e;
    }
  }

  private async toViews(
    db: DataSource | EntityManager,
    rows: DraftRow[],
  ): Promise<DraftView[]> {
    if (rows.length === 0) return [];
    const q = <T>(sql: string, params: unknown[]) => db.query<T[]>(sql, params);

    // Nombres de ámbito y condiciones de todos los borradores, en bloque.
    const departmentIds = uniq(rows.flatMap((r) => r.definition.departmentIds));
    const cropIds = uniq(rows.flatMap((r) => r.definition.cropIds));
    const [departments, crops] = await Promise.all<
      { id: string; name: string }[]
    >([
      departmentIds.length
        ? q<{ id: string; name: string }>(
            `SELECT department_id AS id, name FROM departments WHERE department_id = ANY($1::uuid[])`,
            [departmentIds],
          )
        : [],
      cropIds.length
        ? q<{ id: string; name: string }>(
            `SELECT crop_id AS id, name FROM types_of_crops WHERE crop_id = ANY($1::uuid[])`,
            [cropIds],
          )
        : [],
    ]);
    const departmentName = new Map(departments.map((d) => [d.id, d.name]));
    const cropName = new Map(crops.map((c) => [c.id, c.name]));

    const raws: RawCondition[] = rows.flatMap((r) =>
      r.definition.conditions.map((c, i) => ({
        conditionId: `${r.draft_id}:${i}`,
        source: c.source,
        field: c.field,
        catalogIds: c.catalogIds,
        operator: c.operator,
        optionIds: c.optionIds,
        unitOptionIds: c.unitOptionIds,
        value: c.value,
        valueTo: c.valueTo,
        quantifier: c.quantifier,
        sortOrder: i + 1,
        questionIds: c.questionIds,
      })),
    );
    const views = await this.criteria.resolveConditions(db, raws);
    const viewsOf = new Map<string, ConditionView[]>();
    for (const v of views) {
      const key = v.conditionId.split(':')[0];
      viewsOf.set(key, [...(viewsOf.get(key) ?? []), v]);
    }

    const out: DraftView[] = [];
    for (const r of rows) {
      const open = r.status === 'open';
      const conditions = viewsOf.get(r.draft_id) ?? [];
      const stale =
        open &&
        r.criterion_id !== null &&
        (r.criterion_archived === true ||
          r.criterion_version !== r.base_version);
      let problem: string | null = null;
      if (open) {
        const kept = r.criterion_id
          ? await this.criteria.keptSets(db, r.criterion_id)
          : { options: new Set<string>(), catalog: new Set<string>() };
        problem = (await this.problemOf(db, r.definition, kept)).error;
      }
      const usesSensitive = conditions.some(
        (c) =>
          c.questions.some((x) => x.isSensitive) ||
          (c.field !== null && !!recordFieldDef(c.field)?.isSensitive),
      );
      const isSensitive =
        usesSensitive ||
        r.ever_sensitive === true ||
        (open && r.criterion_id !== null
          ? await this.criteria.storedSensitive(db, r.criterion_id)
          : false);
      out.push({
        draftId: r.draft_id,
        criterionId: r.criterion_id,
        criterionName: r.criterion_name,
        baseVersion: r.base_version,
        definition: toStored(r.definition),
        note: r.note,
        status: r.status,
        origin: r.origin,
        version: r.version,
        authorName: r.author_name,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        closedByName: r.closed_by_name,
        closedAt: r.closed_at,
        stale,
        problem,
        isSensitive,
        resolved: {
          departments: r.definition.departmentIds.map((id) => ({
            departmentId: id,
            name: departmentName.get(id) ?? '',
          })),
          crops: r.definition.cropIds.map((id) => ({
            cropId: id,
            name: cropName.get(id) ?? '',
          })),
          conditions,
        },
      });
    }
    return out;
  }
}

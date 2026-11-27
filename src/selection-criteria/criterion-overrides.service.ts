import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { CriteriaMatrixService } from './criteria-matrix.service';
import type { SetOverrideDto } from './dto/criterion.dto';
import type { OverrideStatus } from './entities/farm-criterion-override.entity';
import type { Actor } from './selection-criteria.service';
import { resolveUserName } from './user-name';

// Spec 113 — ajuste manual por finca × criterio, con motivo obligatorio,
// versión (409) e historial inalterable en la misma transacción (patrón del
// spec 99). "Volver a automático" borra la fila vigente y deja un evento con
// `to_status = NULL`: el siguiente ajuste parte de la versión 0.

export interface OverrideState {
  farmId: string;
  criterionId: string;
  status: OverrideStatus | null;
  version: number;
}

export interface OverrideEventView {
  criterionId: string;
  criterionName: string;
  fromStatus: OverrideStatus | null;
  toStatus: OverrideStatus | null;
  reason: string;
  autoStatus: string;
  criterionVersion: number;
  userName: string;
  createdAt: Date;
}

const CONFLICT =
  'El ajuste cambió mientras se editaba. Recarga y vuelve a intentar.';

@Injectable()
export class CriterionOverridesService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly matrix: CriteriaMatrixService,
  ) {}

  async set(
    criterionId: string,
    farmId: string,
    dto: SetOverrideDto,
    actor: Actor,
  ): Promise<OverrideState> {
    const [criterion] = await this.dataSource.query<
      { archived_at: Date | null }[]
    >(`SELECT archived_at FROM selection_criteria WHERE criterion_id = $1`, [
      criterionId,
    ]);
    if (!criterion || criterion.archived_at) {
      throw new NotFoundException('Criterio no encontrado o archivado');
    }
    // El automático se calcula antes de la transacción (lee mucho); 404 si la
    // finca no existe.
    const auto = await this.matrix.autoStatus(farmId, criterionId);
    if (!auto) throw new NotFoundException('Farm not found');
    const userName = await resolveUserName(this.dataSource, actor.userId);

    return this.dataSource.transaction(async (m) => {
      // Se vuelve a mirar dentro de la transacción: pudo archivarse mientras
      // se calculaba el automático.
      const [locked] = await m.query<{ archived_at: Date | null }[]>(
        `SELECT archived_at FROM selection_criteria WHERE criterion_id = $1 FOR SHARE`,
        [criterionId],
      );
      if (!locked || locked.archived_at) {
        throw new NotFoundException('Criterio no encontrado o archivado');
      }
      const [current] = await m.query<
        { status: OverrideStatus; version: number }[]
      >(
        `SELECT status, version FROM farm_criterion_overrides
          WHERE farm_id = $1 AND criterion_id = $2 FOR UPDATE`,
        [farmId, criterionId],
      );
      if ((current?.version ?? 0) !== dto.expectedVersion) {
        throw new ConflictException(CONFLICT);
      }

      let state: OverrideState;
      if (dto.status === null) {
        if (!current) {
          throw new BadRequestException(
            'No hay un ajuste vigente: el resultado ya es el automático.',
          );
        }
        await m.query(
          `DELETE FROM farm_criterion_overrides WHERE farm_id = $1 AND criterion_id = $2`,
          [farmId, criterionId],
        );
        state = { farmId, criterionId, status: null, version: 0 };
      } else if (current) {
        const [rows] = await m.query<[{ version: number }[], number]>(
          `UPDATE farm_criterion_overrides
              SET status = $3, reason = $4, auto_status_at_override = $5,
                  criterion_version = $6, version = version + 1,
                  updated_by = $7, updated_at = now()
            WHERE farm_id = $1 AND criterion_id = $2
        RETURNING version`,
          [
            farmId,
            criterionId,
            dto.status,
            dto.reason,
            auto.auto,
            auto.criterionVersion,
            actor.userId,
          ],
        );
        state = {
          farmId,
          criterionId,
          status: dto.status,
          version: rows[0].version,
        };
      } else {
        // Dos primeros ajustes simultáneos: la PK rechaza el segundo.
        await m
          .query(
            `INSERT INTO farm_criterion_overrides
               (farm_id, criterion_id, status, reason, auto_status_at_override,
                criterion_version, version, updated_by)
             VALUES ($1, $2, $3, $4, $5, $6, 1, $7)`,
            [
              farmId,
              criterionId,
              dto.status,
              dto.reason,
              auto.auto,
              auto.criterionVersion,
              actor.userId,
            ],
          )
          .catch((error: unknown) => {
            if ((error as { code?: string } | null)?.code === '23505') {
              throw new ConflictException(CONFLICT);
            }
            throw error;
          });
        state = { farmId, criterionId, status: dto.status, version: 1 };
      }

      await m.query(
        `INSERT INTO farm_criterion_override_events
           (farm_id, criterion_id, from_status, to_status, reason, auto_status,
            criterion_version, user_id, user_name)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          farmId,
          criterionId,
          current?.status ?? null,
          dto.status,
          dto.reason,
          auto.auto,
          auto.criterionVersion,
          actor.userId,
          userName,
        ],
      );
      return state;
    });
  }

  async history(
    farmId: string,
    criterionId?: string,
  ): Promise<OverrideEventView[]> {
    const [farm] = await this.dataSource.query<{ farm_id: string }[]>(
      `SELECT farm_id FROM farms WHERE farm_id = $1`,
      [farmId],
    );
    if (!farm) throw new NotFoundException('Farm not found');
    return this.dataSource.query<OverrideEventView[]>(
      `SELECT e.criterion_id AS "criterionId", c.name AS "criterionName",
              e.from_status AS "fromStatus", e.to_status AS "toStatus", e.reason,
              e.auto_status AS "autoStatus", e.criterion_version AS "criterionVersion",
              e.user_name AS "userName", e.created_at AT TIME ZONE 'UTC' AS "createdAt"
         FROM farm_criterion_override_events e
         JOIN selection_criteria c ON c.criterion_id = e.criterion_id
        WHERE e.farm_id = $1 AND ($2::uuid IS NULL OR e.criterion_id = $2::uuid)
        ORDER BY e.created_at DESC, e.event_id DESC`,
      [farmId, criterionId ?? null],
    );
  }
}

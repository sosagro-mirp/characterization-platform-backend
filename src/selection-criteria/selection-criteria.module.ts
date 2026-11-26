import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CoverageModule } from '../coverage/coverage.module';
import { DataExportLog } from '../production-units/entities/data-export-log.entity';
import { CriteriaMatrixService } from './criteria-matrix.service';
import { CriterionOverridesService } from './criterion-overrides.service';
import {
  FarmCriterionOverride,
  FarmCriterionOverrideEvent,
} from './entities/farm-criterion-override.entity';
import {
  SelectionCriterion,
  SelectionCriterionCondition,
  SelectionCriterionConditionQuestion,
  SelectionCriterionCrop,
  SelectionCriterionDepartment,
  SelectionCriterionRevision,
} from './entities/selection-criterion.entity';
import { SelectionCriteriaController } from './selection-criteria.controller';
import { SelectionCriteriaExportService } from './selection-criteria-export.service';
import { SelectionCriteriaService } from './selection-criteria.service';

// Spec 113. No importa `UnitSelectionsModule` (evita el ciclo): es la
// selección la que importa este módulo para guardar `criteria_snapshot`.
@Module({
  imports: [
    TypeOrmModule.forFeature([
      SelectionCriterion,
      SelectionCriterionDepartment,
      SelectionCriterionCrop,
      SelectionCriterionCondition,
      SelectionCriterionConditionQuestion,
      SelectionCriterionRevision,
      FarmCriterionOverride,
      FarmCriterionOverrideEvent,
      DataExportLog,
    ]),
    CoverageModule,
  ],
  controllers: [SelectionCriteriaController],
  providers: [
    SelectionCriteriaService,
    CriteriaMatrixService,
    CriterionOverridesService,
    SelectionCriteriaExportService,
  ],
  exports: [CriteriaMatrixService],
})
export class SelectionCriteriaModule {}

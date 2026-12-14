import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ActorType } from 'src/actor-types/entities/actor-type.entity';
import { CampaignSession } from 'src/campaign-sessions/entities/campaign-session.entity';
import { Campaign } from 'src/campaigns/entities/campaign.entity';
import { CampaignStep } from 'src/campaigns/entities/campaign-step.entity';
import { StepCondition } from 'src/campaigns/entities/step-condition.entity';
import { Department } from 'src/departments/entities/department.entity';
import { Farm } from 'src/farms/entities/farm.entity';
import { Farmer } from 'src/farmers/entities/farmer.entity';
import { FarmerDocumentCollision } from 'src/farmers/entities/farmer-document-collision.entity';
import { Instrument } from 'src/instruments/entities/instrument.entity';
import { Response } from 'src/responses/entities/response.entity';
import { Town } from 'src/towns/entities/town.entity';
import { TypeOfCrop } from 'src/types-of-crops/entities/type-of-crop.entity';
import { User } from 'src/users/entities/user.entity';
import { SurveysController } from './surveys.controller';
import { Survey } from './entities/survey.entity';
import { SurveysService } from './surveys.service';
import { ConsentsModule } from '../consents/consents.module';
import { FarmerExtractionModule } from '../farmer-extraction/farmer-extraction.module';
import { MediaAttachmentsModule } from 'src/media-attachments/media-attachments.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Survey,
      Instrument,
      Farmer,
      FarmerDocumentCollision,
      Farm,
      User,
      ActorType,
      Department,
      Town,
      TypeOfCrop,
      Response,
      // Spec 104 (etapa C) — las campañas ya no tienen módulo propio: sus
      // entidades se registran aquí para la lectura histórica (encuestas con
      // sesión, constancias por sesión y conteos del borrado de productores).
      Campaign,
      CampaignStep,
      StepCondition,
      CampaignSession,
    ]),
    ConsentsModule,
    FarmerExtractionModule,
    MediaAttachmentsModule,
  ],
  controllers: [SurveysController],
  providers: [SurveysService],
})
export class SurveysModule {}

import { existsSync, readdirSync } from 'fs';
import { join } from 'path';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { SentryModule, SentryGlobalFilter } from '@sentry/nestjs/setup';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard';
import { RolesGuard } from './auth/guards/roles.guard';
import { ApiKeyAuthGuard } from './auth/guards/api-key-auth.guard';
import { ApiKeyScopeGuard } from './auth/guards/api-key-scope.guard';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { FarmersModule } from './farmers/farmers.module';
import { FarmerFarmsModule } from './farmer-farms/farmer-farms.module';
import { FarmPlotsModule } from './farm-plots/farm-plots.module';
import { FarmsModule } from './farms/farms.module';
import { CooperativesModule } from './cooperatives/cooperatives.module';
import { TownsModule } from './towns/towns.module';
import { DepartmentsModule } from './departments/departments.module';
import { TypesOfCropsModule } from './types-of-crops/types-of-crops.module';
import { UsersModule } from './users/users.module';
import { InstitutionsModule } from './institutions/institutions.module';
import { TypesOfInstitutionsModule } from './types-of-institutions/types-of-institutions.module';
import { ObjectivesModule } from './objectives/objectives.module';
import { RolesModule } from './roles/roles.module';
import { LaboratoriesModule } from './laboratories/laboratories.module';
import { TechnologiesModule } from './technologies/technologies.module';
import { DevicesModule } from './devices/devices.module';
import { TypesOfConnectionsModule } from './types-of-connections/types-of-connections.module';
import { FarmersConnectionsModule } from './farmers-connections/farmers-connections.module';
import { InstrumentsModule } from './instruments/instruments.module';
import { SectionsModule } from './sections/sections.module';
import { SurveysModule } from './surveys/surveys.module';
import { ResponsesModule } from './responses/responses.module';
import { QuestionsModule } from './questions/questions.module';
import { TypesOfQuestionsModule } from './types-of-questions/types-of-questions.module';
import { ObstaclesModule } from './obstacles/obstacles.module';
import { DigitalFuncionalityModule } from './digital-funcionality/digital-funcionality.module';
import { OptionsQuestionModule } from './options-question/options-question.module';
import { ActorTypesModule } from './actor-types/actor-types.module';
import { AuthModule } from './auth/auth.module';
import { CampaignsModule } from './campaigns/campaigns.module';
import { CampaignSessionsModule } from './campaign-sessions/campaign-sessions.module';
import { HealthModule } from './health/health.module';
import { ChangeRequestsModule } from './change-requests/change-requests.module';
import { MediaAttachmentsModule } from './media-attachments/media-attachments.module';
import { StorageModule } from './storage/storage.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { CoverageModule } from './coverage/coverage.module';
import { ProductionUnitsModule } from './production-units/production-units.module';
import { UnitSelectionsModule } from './unit-selections/unit-selections.module';
import { SelectionCriteriaModule } from './selection-criteria/selection-criteria.module';
import { ApiKeysModule } from './api-keys/api-keys.module';
import { ConsentsModule } from './consents/consents.module';
import { PublicSurveysModule } from './public-surveys/public-surveys.module';

/**
 * Spec 97 (D-H4-13): las migraciones de datos (`*Data.js`) no corren solas al
 * arrancar; se aplican a mano con `pnpm migration:run`. Sin `dist/migrations`
 * (p. ej. pruebas sin compilar) no hay nada que correr.
 */
function autoRunMigrations(): string[] {
  const dir = join(process.cwd(), 'dist', 'migrations');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.endsWith('.js') && !file.endsWith('Data.js'))
    .map((file) => join(dir, file));
}

@Module({
  imports: [
    SentryModule.forRoot(),
    ConfigModule.forRoot({ isGlobal: true }),
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.LOG_LEVEL ?? 'info',
        transport:
          process.env.NODE_ENV === 'production'
            ? { target: 'pino/file', options: { destination: 1 } }
            : {
                target: 'pino-pretty',
                options: {
                  colorize: true,
                  singleLine: false,
                  translateTime: 'SYS:standard',
                  ignore: 'pid,hostname',
                },
              },
      },
    }),
    ThrottlerModule.forRoot([
      {
        ttl: 60_000, // 1 minute
        limit: 60, // 60 requests per minute per IP
      },
    ]),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const databaseUrl = configService.get<string>('DATABASE_URL');
        const dbHost = configService.get<string>('DB_HOST');
        const dbPort = parseInt(
          configService.get<string>('DB_PORT') || '5432',
          10,
        );
        const dbName = configService.get<string>('DB_NAME');
        const dbUser = configService.get<string>('DB_USER');
        const dbPassword = configService.get<string>('DB_PASSWORD');
        const dbSsl = configService.get<string>('DB_SSL') === 'true';
        const nodeEnv = configService.get<string>('NODE_ENV');

        return {
          type: 'postgres',
          ...(databaseUrl
            ? { url: databaseUrl }
            : {
                host: dbHost,
                port: dbPort,
                database: dbName,
                username: dbUser,
                password: dbPassword,
              }),
          ssl: dbSsl ? { rejectUnauthorized: false } : false,
          extra: { max: 20 },
          autoLoadEntities: true,
          synchronize: configService.get<string>('DB_SYNC') === 'true',
          migrationsRun: nodeEnv === 'production',
          // Spec 97 (D-H4-13): las migraciones de datos (`*Data.js`) no corren
          // solas al arrancar; se aplican a mano con `pnpm migration:run`.
          migrations: autoRunMigrations(),
          logging: nodeEnv !== 'production',
        };
      },
    }),
    FarmersModule,
    FarmerFarmsModule,
    FarmPlotsModule,
    FarmsModule,
    CooperativesModule,
    TownsModule,
    DepartmentsModule,
    TypesOfCropsModule,
    UsersModule,
    InstitutionsModule,
    TypesOfInstitutionsModule,
    ObjectivesModule,
    RolesModule,
    LaboratoriesModule,
    TechnologiesModule,
    DevicesModule,
    TypesOfConnectionsModule,
    FarmersConnectionsModule,
    InstrumentsModule,
    SectionsModule,
    SurveysModule,
    ResponsesModule,
    QuestionsModule,
    TypesOfQuestionsModule,
    ObstaclesModule,
    DigitalFuncionalityModule,
    OptionsQuestionModule,
    ActorTypesModule,
    AuthModule,
    CampaignsModule,
    CampaignSessionsModule,
    HealthModule,
    ChangeRequestsModule,
    MediaAttachmentsModule,
    StorageModule,
    DashboardModule,
    CoverageModule,
    ProductionUnitsModule,
    UnitSelectionsModule,
    SelectionCriteriaModule,
    ApiKeysModule,
    ConsentsModule,
    PublicSurveysModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_FILTER, useClass: SentryGlobalFilter },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: ApiKeyAuthGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: ApiKeyScopeGuard },
  ],
})
export class AppModule {}

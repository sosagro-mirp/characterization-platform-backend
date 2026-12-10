import './instrument';

import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { configureTrustProxy } from './trust-proxy';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
  });
  app.useLogger(app.get(Logger));

  // IP real del cliente detrás de los proxies de Railway (ver trust-proxy.ts):
  // el ThrottlerGuard cuenta las peticiones por req.ip.
  configureTrustProxy(app);

  // Security headers
  app.use(helmet());

  // CORS configuration from CORS_ORIGINS env var (comma-separated list)
  const corsOrigins = (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  app.enableCors({
    origin: corsOrigins.length > 0 ? corsOrigins : false,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const config = new DocumentBuilder()
    .setTitle('SOSAgro Characterization Platform API')
    .setDescription(
      'API REST para la plataforma de caracterización agrícola. ' +
        'Permite diseñar instrumentos de encuesta y aplicarlos a agricultores.',
    )
    .setVersion('1.0')
    .addServer('http://localhost:3000', 'Desarrollo local')
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description:
          'Pega aquí el accessToken devuelto por POST /api/auth/login',
      },
      'bearer',
    )
    .addApiKey(
      {
        type: 'apiKey',
        name: 'X-API-Key',
        in: 'header',
        description:
          'API key de cliente automatizado (ej. el MCP de administración). Formato: sosagro_sk_<prefijo>_<secreto>',
      },
      'apiKey',
    )
    .build();

  const document = SwaggerModule.createDocument(app, config);

  document.tags = [
    { name: 'Departments' },
    { name: 'Towns' },
    { name: 'Cooperatives' },
    { name: 'Farmers' },
    { name: 'Farms' },
    { name: 'Actor Types' },
    { name: 'Instruments' },
    { name: 'Sections' },
    { name: 'Questions' },
    { name: 'Question Types' },
    { name: 'Options' },
    { name: 'Surveys' },
    { name: 'Responses' },
    { name: 'Users' },
    { name: 'Auth' },
    { name: 'API Keys' },
    { name: 'Health' },
  ];

  SwaggerModule.setup('api/docs', app, document, {
    swaggerOptions: {
      persistAuthorization: true,
    },
  });

  await app.listen(process.env.PORT ?? 3000);
}
void bootstrap();

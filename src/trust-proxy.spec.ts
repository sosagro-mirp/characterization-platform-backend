import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type { Request } from 'express';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import {
  RAILWAY_PROXY_HOPS,
  configureTrustProxy,
  resolveTrustProxyHops,
} from './trust-proxy';

/**
 * Rama `bug/backend-trust-proxy` (2026-12-10). Sin `trust proxy`, `req.ip` era
 * la IP del proxy interno de Railway y el limitador repartía a todos los
 * usuarios en unos pocos cupos compartidos. Estas pruebas reproducen la cadena
 * real de producción: `x-forwarded-for: <cliente>, <borde de Railway>` sobre un
 * socket que es el proxy interno (aquí, 127.0.0.1).
 */

@Controller()
class IpController {
  @Get('ip')
  ip(@Req() req: Request) {
    return { ip: req.ip };
  }

  @Get('limited')
  @UseGuards(ThrottlerGuard)
  limited() {
    return { ok: true };
  }
}

const EDGE = '152.233.23.194';
const forwardedFor = (client: string) => `${client}, ${EDGE}`;

async function createApp(env: NodeJS.ProcessEnv) {
  const moduleRef = await Test.createTestingModule({
    imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 1 }])],
    controllers: [IpController],
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureTrustProxy(app, env);
  await app.init();
  return app;
}

describe('resolveTrustProxyHops', () => {
  it('confía en los 2 saltos de Railway en producción', () => {
    expect(resolveTrustProxyHops({ NODE_ENV: 'production' })).toBe(
      RAILWAY_PROXY_HOPS,
    );
    expect(RAILWAY_PROXY_HOPS).toBe(2);
  });

  it('no confía en ningún proxy fuera de producción', () => {
    expect(resolveTrustProxyHops({ NODE_ENV: 'development' })).toBe(0);
    expect(resolveTrustProxyHops({})).toBe(0);
  });

  it('TRUST_PROXY_HOPS manda sobre el valor por defecto', () => {
    expect(
      resolveTrustProxyHops({ NODE_ENV: 'production', TRUST_PROXY_HOPS: '1' }),
    ).toBe(1);
    expect(resolveTrustProxyHops({ TRUST_PROXY_HOPS: '0' })).toBe(0);
  });

  it('rechaza un TRUST_PROXY_HOPS inválido', () => {
    for (const bad of ['-1', '1.5', 'true', 'dos']) {
      expect(() => resolveTrustProxyHops({ TRUST_PROXY_HOPS: bad })).toThrow(
        /TRUST_PROXY_HOPS/,
      );
    }
  });
});

describe('trust proxy con la cadena de Railway', () => {
  let app: NestExpressApplication;

  afterEach(async () => {
    await app?.close();
  });

  it('req.ip es la IP del cliente, no la del proxy', async () => {
    app = await createApp({ NODE_ENV: 'production' });
    const res = await request(app.getHttpServer())
      .get('/ip')
      .set('X-Forwarded-For', forwardedFor('186.114.63.202'));
    expect((res.body as { ip: string }).ip).toBe('186.114.63.202');
  });

  it('un x-forwarded-for antepuesto por el cliente no falsea su IP', async () => {
    app = await createApp({ NODE_ENV: 'production' });
    const res = await request(app.getHttpServer())
      .get('/ip')
      .set('X-Forwarded-For', `6.6.6.6, ${forwardedFor('186.114.63.202')}`);
    expect((res.body as { ip: string }).ip).toBe('186.114.63.202');
  });

  it('el limitador da a cada cliente su propio cupo', async () => {
    app = await createApp({ NODE_ENV: 'production' });
    const server = app.getHttpServer();
    const hit = (client: string) =>
      request(server)
        .get('/limited')
        .set('X-Forwarded-For', forwardedFor(client));

    expect((await hit('10.0.0.1')).status).toBe(200);
    expect((await hit('10.0.0.1')).status).toBe(429);
    // Otro cliente detrás del mismo proxy no hereda el cupo agotado.
    expect((await hit('10.0.0.2')).status).toBe(200);
  });
});

describe('bootstrap', () => {
  it('main.ts aplica configureTrustProxy a la aplicación', () => {
    const main = readFileSync(join(__dirname, 'main.ts'), 'utf8');
    expect(main).toMatch(/^\s*configureTrustProxy\(app\);/m);
  });
});

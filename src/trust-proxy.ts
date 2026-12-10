import type { NestExpressApplication } from '@nestjs/platform-express';

/**
 * Saltos de proxy que hay delante del backend en Railway, medidos en los logs de
 * producción el 2026-12-10:
 *
 *   cliente ──▶ borde de Railway (152.233.x.x) ──▶ proxy interno (100.64.0.x) ──▶ Node
 *
 * La petición llega con `x-forwarded-for: <cliente>, <borde>` y el socket es el
 * proxy interno. Confiando en 2 saltos, `req.ip` es la IP del cliente; un valor
 * que el propio cliente anteponga en `x-forwarded-for` queda a la izquierda y se
 * ignora. Sin `trust proxy`, `req.ip` era la IP del proxy interno y el
 * `ThrottlerGuard` repartía a todos los usuarios en unos pocos cupos compartidos.
 */
export const RAILWAY_PROXY_HOPS = 2;

/**
 * Saltos de proxy en los que confiar. `TRUST_PROXY_HOPS` lo fija explícitamente
 * (entero ≥ 0); si no está, 2 en producción (Railway) y 0 fuera de ella, donde no
 * hay proxy y confiar en `x-forwarded-for` permitiría falsear la IP.
 */
export function resolveTrustProxyHops(env: NodeJS.ProcessEnv): number {
  const raw = env.TRUST_PROXY_HOPS?.trim();
  if (raw) {
    const hops = Number(raw);
    if (!Number.isInteger(hops) || hops < 0) {
      throw new Error(
        `TRUST_PROXY_HOPS debe ser un entero mayor o igual a 0 (recibido: "${raw}")`,
      );
    }
    return hops;
  }
  return env.NODE_ENV === 'production' ? RAILWAY_PROXY_HOPS : 0;
}

export function configureTrustProxy(
  app: NestExpressApplication,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const hops = resolveTrustProxyHops(env);
  app.set('trust proxy', hops);
  return hops;
}

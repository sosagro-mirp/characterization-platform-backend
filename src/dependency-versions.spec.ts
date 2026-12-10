import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Guarda de regresión de la rama `bug/backend-deps-vulnerabilities` (2026-12-10).
 *
 * Lee `pnpm-lock.yaml` (sin red) y falla si vuelve a resolverse una versión con
 * avisos de seguridad conocidos en una dependencia que corre en producción.
 * Solo se compara dentro de cada versión mayor listada: otras mayores del mismo
 * paquete (p. ej. `path-to-regexp@0.1.x` de herramientas de desarrollo) no se tocan.
 *
 * Si un `pnpm update` o un cambio de `overrides` baja alguna de estas versiones,
 * esta prueba lo detecta antes del merge. Ver la entrada «Vulnerabilidades de
 * dependencias en `backend/`» de `spec/backlog.md`.
 */

/** paquete → versión mínima segura, por versión mayor. */
const MINIMUM_SAFE: Record<string, Record<number, string>> = {
  'proxy-addr': { 2: '2.0.8' }, // crítica: suplantación de IP
  'cross-spawn': { 7: '7.1.1' }, // crítica: inyección de comandos (Windows)
  multer: { 2: '2.5.0' }, // altas: DoS en subidas multipart
  'body-parser': { 2: '2.4.0' }, // alta: DoS
  'path-to-regexp': { 8: '8.4.0' }, // alta: DoS en el ruteo
  '@nestjs/core': { 11: '11.1.18' },
  '@nestjs/platform-express': { 11: '11.1.18' },
  typeorm: { 0: '0.3.31' }, // moderadas: inyección SQL en UpdateQueryBuilder
  lodash: { 4: '4.18.1' },
  'brace-expansion': { 1: '1.1.21', 2: '2.1.7' },
};

function parse(version: string): number[] {
  return version
    .split(/[-+]/)[0]
    .split('.')
    .map((n) => Number(n));
}

function lessThan(a: string, b: string): boolean {
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] < y[i];
  }
  return false;
}

/** Versiones resueltas de un paquete en la sección `packages:` del lockfile. */
function resolvedVersions(lockfile: string, name: string): string[] {
  const escaped = name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const pattern = new RegExp(
    `^  '?${escaped}@(\\d+\\.\\d+\\.\\d+[^:'(]*)'?:`,
    'gm',
  );
  return [...new Set([...lockfile.matchAll(pattern)].map((m) => m[1]))];
}

describe('Versiones de dependencias sin avisos de seguridad conocidos', () => {
  const lockfile = readFileSync(
    join(__dirname, '..', 'pnpm-lock.yaml'),
    'utf8',
  );

  it.each(Object.entries(MINIMUM_SAFE))(
    '%s no baja de su versión segura',
    (name, byMajor) => {
      const versions = resolvedVersions(lockfile, name);
      expect(versions.length).toBeGreaterThan(0);

      const vulnerable = versions.filter((v) => {
        const minimum = byMajor[parse(v)[0]];
        return minimum !== undefined && lessThan(v, minimum);
      });
      expect(vulnerable).toEqual([]);
    },
  );

  it('declara los overrides de dependencias indirectas', () => {
    const workspace = readFileSync(
      join(__dirname, '..', 'pnpm-workspace.yaml'),
      'utf8',
    );
    expect(workspace).toMatch(/^overrides:/m);
    expect(workspace).toMatch(/cross-spawn@/);
    expect(workspace).toMatch(/brace-expansion@/);
  });
});

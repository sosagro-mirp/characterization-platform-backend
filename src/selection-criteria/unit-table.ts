/**
 * Spec 114 (D114-8/9) — tabla fija de unidades convertibles. Puro.
 *
 * Reconoce una lista cerrada de textos. Un paréntesis solo se acepta si es la
 * abreviatura de esa misma unidad («hectárea (ha)» sí, «kg (por hectárea)» no).
 * No usa el normalizador de `surveys/unit-conversion.ts`, que borra cualquier
 * paréntesis. Lo que no está aquí (arrobas, cargas, rendimientos, monedas,
 * meses, años…) no se convierte.
 */

import { REGIONAL_AREA_HECTARES } from '../surveys/unit-conversion';

export type UnitDimension = 'area' | 'time' | 'mass' | 'volume';

export interface UnitInfo {
  dimension: UnitDimension;
  /** Cantidad de la unidad base de su dimensión (ha, minuto, kg, L) por unidad. */
  factor: number;
}

interface UnitDef extends UnitInfo {
  aliases: string[];
}

const UNITS: UnitDef[] = [
  { dimension: 'area', factor: 1, aliases: ['ha', 'hectarea', 'hectareas'] },
  {
    dimension: 'area',
    factor: 1 / 10_000,
    aliases: ['m2', 'mt2', 'metro cuadrado', 'metros cuadrados'],
  },
  {
    dimension: 'area',
    factor: 100,
    aliases: ['km2', 'kilometro cuadrado', 'kilometros cuadrados'],
  },
  {
    dimension: 'area',
    factor: REGIONAL_AREA_HECTARES,
    aliases: ['fanegada', 'fanegadas', 'cuadra', 'cuadras', 'plaza', 'plazas'],
  },
  {
    dimension: 'time',
    factor: 1,
    aliases: ['min', 'minuto', 'minutos'],
  },
  { dimension: 'time', factor: 60, aliases: ['h', 'hora', 'horas'] },
  { dimension: 'time', factor: 1440, aliases: ['dia', 'dias'] },
  {
    dimension: 'mass',
    factor: 1,
    aliases: ['kg', 'kilogramo', 'kilogramos'],
  },
  {
    dimension: 'mass',
    factor: 1000,
    aliases: ['t', 'ton', 'tonelada', 'toneladas'],
  },
  { dimension: 'volume', factor: 1, aliases: ['l', 'lt', 'litro', 'litros'] },
  {
    dimension: 'volume',
    factor: 1000,
    aliases: ['m3', 'metro cubico', 'metros cubicos'],
  },
];

const BY_ALIAS = new Map<string, UnitDef>(
  UNITS.flatMap((u) => u.aliases.map((a) => [a, u] as const)),
);

function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/²/g, '2')
    .replace(/³/g, '3')
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function unitFactor(text: string): UnitInfo | null {
  const key = normalize(text);
  const paren = /^(.*?)\s*\(([^)]*)\)$/.exec(key);
  if (paren) {
    const base = BY_ALIAS.get(paren[1].trim());
    const abbreviation = BY_ALIAS.get(paren[2].trim());
    if (!base || base !== abbreviation) return null;
    return { dimension: base.dimension, factor: base.factor };
  }
  const def = BY_ALIAS.get(key);
  return def ? { dimension: def.dimension, factor: def.factor } : null;
}

/** Valor expresado en `to`, o `null` si alguna unidad no está o difiere la dimensión. */
export function convertUnit(
  value: number,
  from: string,
  to: string,
): number | null {
  const a = unitFactor(from);
  const b = unitFactor(to);
  if (!a || !b || a.dimension !== b.dimension) return null;
  return (value * a.factor) / b.factor;
}

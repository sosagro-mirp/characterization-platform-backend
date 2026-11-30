/**
 * Spec 113 — Excel de criterios: se afirma sobre el ARTEFACTO.
 * `spec/113_criterios_seleccion_unidades_productivas.md`, sección "Excel".
 *
 * Lección del spec 98: el libro se escribe a un buffer y se vuelve a abrir con
 * ExcelJS antes de afirmar hojas, rellenos, orden de columnas y autofiltro.
 *
 * ESTAS PRUEBAS NACEN EN ROJO: `criteria-workbook` no existe. Contrato
 * propuesto: `buildCriteriaWorkbook(input)` arma el libro sin tocar la base;
 * `SelectionCriteriaExportService` lo usa y además registra `data_export_logs`
 * (eso lo cubre `test/e2e-113-criterios-seleccion.e2e-spec.ts`).
 *
 * Criterio cubierto: C18.
 */
import * as ExcelJS from 'exceljs';

type Status =
  | 'cumple'
  | 'parcial'
  | 'no_cumple'
  | 'sin_informacion'
  | 'no_aplica';

interface WorkbookInput {
  criteria: {
    criterionId: string;
    name: string;
    phase: 'preselection' | 'selection';
    kind: 'inclusion' | 'exclusion';
    weight: 'mandatory' | 'desirable';
    archived: boolean;
    isSensitive: boolean;
    conditions: {
      conditionId: string;
      instrument: string;
      question: string;
      operator: string;
      values: string;
    }[];
  }[];
  rows: {
    farmId: string;
    name: string;
    department: string | null;
    results: Record<
      string,
      { effective: Status; adjusted: boolean; incomplete: boolean }
    >;
    preselection: string;
    selection: string;
  }[];
  adjustments: {
    farm: string;
    criterion: string;
    auto: Status;
    override: Status;
    reason: string;
    stale: boolean;
  }[];
  meta: { user: string; filters: Record<string, unknown> };
}

interface WorkbookModule {
  buildCriteriaWorkbook(this: void, input: WorkbookInput): ExcelJS.Workbook;
}

const GREEN = 'FFC6EFCE';
const YELLOW = 'FFFFEB9C';
const RED = 'FFFFC7CE';
const GREY = 'FFD9D9D9';
const LIGHT_GREY = 'FFF2F2F2';

const condition = (id: string) => ({
  conditionId: id,
  instrument: 'S2.5',
  question: 'Área en café',
  operator: '≥',
  values: '1 ha',
});

const INPUT: WorkbookInput = {
  criteria: [
    {
      criterionId: 'inc',
      name: 'Área mínima',
      phase: 'preselection',
      kind: 'inclusion',
      weight: 'mandatory',
      archived: false,
      isSensitive: false,
      conditions: [condition('c1'), condition('c2')],
    },
    {
      criterionId: 'exc',
      name: 'Cultivos ilícitos',
      phase: 'preselection',
      kind: 'exclusion',
      weight: 'mandatory',
      archived: false,
      isSensitive: false,
      conditions: [condition('c3')],
    },
    {
      criterionId: 'old',
      name: 'Criterio archivado',
      phase: 'selection',
      kind: 'inclusion',
      weight: 'desirable',
      archived: true,
      isSensitive: false,
      conditions: [condition('c4')],
    },
  ],
  rows: [
    {
      farmId: 'a',
      name: 'Finca A',
      department: 'Antioquia',
      results: {
        inc: { effective: 'cumple', adjusted: true, incomplete: false },
        exc: { effective: 'cumple', adjusted: false, incomplete: false },
        old: { effective: 'cumple', adjusted: false, incomplete: false },
      },
      preselection: 'Excluida',
      selection: 'Sin criterios',
    },
    {
      farmId: 'b',
      name: 'Finca B',
      department: 'Antioquia',
      results: {
        inc: { effective: 'parcial', adjusted: false, incomplete: true },
        exc: { effective: 'no_cumple', adjusted: false, incomplete: false },
        old: { effective: 'cumple', adjusted: false, incomplete: false },
      },
      preselection: 'Incompleta',
      selection: 'Sin criterios',
    },
    {
      farmId: 'c',
      name: 'Finca C',
      department: 'Caquetá',
      results: {
        inc: {
          effective: 'sin_informacion',
          adjusted: false,
          incomplete: true,
        },
        exc: { effective: 'no_aplica', adjusted: false, incomplete: false },
        old: { effective: 'cumple', adjusted: false, incomplete: false },
      },
      preselection: 'Incompleta',
      selection: 'Sin criterios',
    },
  ],
  adjustments: [
    {
      farm: 'Finca A',
      criterion: 'Área mínima',
      auto: 'parcial',
      override: 'cumple',
      reason: 'Verificado en visita',
      stale: false,
    },
  ],
  meta: { user: 'investigador@test.local', filters: {} },
};

async function roundTrip(input: WorkbookInput): Promise<ExcelJS.Workbook> {
  const modulePath = './criteria-workbook';
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const workbook = require(modulePath) as WorkbookModule;
  const buffer = await workbook.buildCriteriaWorkbook(input).xlsx.writeBuffer();
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as ArrayBuffer);
  return wb;
}

const headers = (ws: ExcelJS.Worksheet) =>
  (ws.getRow(1).values as unknown[]).slice(1).map((v) => `${v as string}`);

const fill = (cell: ExcelJS.Cell) =>
  (cell.fill as ExcelJS.FillPattern | undefined)?.fgColor?.argb;

describe('Spec 113 — C18: libro de criterios', () => {
  it('trae las cinco hojas, en orden', async () => {
    const wb = await roundTrip(INPUT);
    expect(wb.worksheets.map((s) => s.name)).toEqual([
      'Criterios',
      'Preguntas',
      'Matriz',
      'Ajustes',
      'Metadatos',
    ]);
  });

  it('los criterios archivados no salen en ninguna hoja', async () => {
    const wb = await roundTrip(INPUT);
    for (const ws of wb.worksheets) {
      ws.eachRow((row) => {
        row.eachCell((cell) => {
          expect(cell.text).not.toContain('Criterio archivado');
        });
      });
    }
    expect(headers(wb.getWorksheet('Matriz')!)).not.toContain(
      'Criterio archivado',
    );
  });

  it('Preguntas trae una fila por condición', async () => {
    const ws = (await roundTrip(INPUT)).getWorksheet('Preguntas')!;
    expect(ws.rowCount - 1).toBe(3); // c1, c2 y c3; c4 es del archivado
  });

  it('Matriz: columnas fijas y luego una por criterio, en orden', async () => {
    const ws = (await roundTrip(INPUT)).getWorksheet('Matriz')!;
    const h = headers(ws);
    expect(h.slice(-2)).toEqual(['Área mínima', 'Cultivos ilícitos']);
    expect(h).toEqual(
      expect.arrayContaining(['Finca', 'Preselección', 'Selección']),
    );
  });

  it('Matriz: colores por favorabilidad; la exclusión cumplida va en rojo', async () => {
    const ws = (await roundTrip(INPUT)).getWorksheet('Matriz')!;
    const h = headers(ws);
    const inc = h.indexOf('Área mínima') + 1;
    const exc = h.indexOf('Cultivos ilícitos') + 1;
    expect(fill(ws.getRow(2).getCell(inc))).toBe(GREEN); // cumple
    expect(fill(ws.getRow(3).getCell(inc))).toBe(YELLOW); // parcial
    expect(fill(ws.getRow(4).getCell(inc))).toBe(GREY); // sin información
    expect(fill(ws.getRow(2).getCell(exc))).toBe(RED); // excluye
    expect(fill(ws.getRow(3).getCell(exc))).toBe(GREEN); // no excluye
    expect(fill(ws.getRow(4).getCell(exc))).toBe(LIGHT_GREY); // no aplica
  });

  it('Matriz: * marca ajuste manual y ! marca incompleto', async () => {
    const ws = (await roundTrip(INPUT)).getWorksheet('Matriz')!;
    const inc = headers(ws).indexOf('Área mínima') + 1;
    expect(ws.getRow(2).getCell(inc).text).toContain('*');
    expect(ws.getRow(3).getCell(inc).text).toContain('!');
  });

  it('autofiltro hasta la última fila en Criterios, Preguntas, Matriz y Ajustes', async () => {
    const wb = await roundTrip(INPUT);
    for (const name of ['Criterios', 'Preguntas', 'Matriz', 'Ajustes']) {
      const ws = wb.getWorksheet(name)!;
      // Al releer, ExcelJS devuelve el rango como cadena A1 ("A1:K4").
      const ref = ws.autoFilter as unknown as string;
      const end = /:([A-Z]+)(\d+)$/.exec(ref);
      expect(end).not.toBeNull();
      expect(Number(end![2])).toBe(ws.rowCount);
      expect(ws.getColumn(end![1]).number).toBe(headers(ws).length);
    }
  });

  it('Metadatos trae la leyenda de colores y las reglas de precedencia', async () => {
    const ws = (await roundTrip(INPUT)).getWorksheet('Metadatos')!;
    const text: string[] = [];
    ws.eachRow((row) => row.eachCell((c) => text.push(c.text)));
    const all = text.join(' | ');
    expect(all).toMatch(/Excluida/);
    expect(all).toMatch(/Cumple obligatorios/);
    expect(all).toMatch(/Sin información/);
  });
});

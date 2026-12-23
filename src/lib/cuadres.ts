import * as XLSX from 'xlsx';
export type Cuadre = {
  punto: number;
  nombre: string;
  jornada: string;
  cierre: string | null;
  moderador: string;
  nota: string;
  efectivo: string;
  transferencia: string;
  sistema_ef: string;
  sistema_tr: string;
  ef: string;
  tr: string;
  actual: boolean;
  revision?: {
    fecha: string;
    producto: number;
    nombre: string | null;
    completa: boolean;
    cantidad: number;
    referencia: string;
  }[];
  cambios: {
    admin: number;
    fecha: string;
    efectivo: number;
    transferencia: number;
    nota: string;
  }[];
};
export const diferencia = (r: Cuadre) =>
  Math.round(
    (+r.efectivo + +r.transferencia - +r.sistema_ef - +r.sistema_tr) * 100,
  ) / 100;
export const estado = (r: Cuadre) =>
  !r.cierre
    ? r.actual
      ? 'Abierta'
      : 'Pendiente'
    : diferencia(r) > 0
      ? 'Sobrante'
      : diferencia(r) < 0
        ? 'Faltante'
        : 'Cuadrado';

export function libroCaja(rows: Cuadre[], global: boolean) {
  const book = XLSX.utils.book_new();
  const points = new Map(rows.map((r) => [r.punto, r.nombre]));
  function sheet(name: string, list: Cuadre[]) {
    const days = new Map<string, number[]>();
    for (const r of list) {
      const amounts = days.get(r.jornada) ?? [0, 0, 0];
      if (r.cierre) {
        amounts[0] += Math.round(Number(r.efectivo) * 100);
        amounts[1] += Math.round(Number(r.transferencia) * 100);
        amounts[2]++;
      }
      days.set(r.jornada, amounts);
    }
    const data: any[][] = [['FECHA', 'EFECTIVO', 'TRANSFERENCIA', 'TOTAL']];
    const totals = [0, 0, 0];
    const cell = (v: number, f?: string) => ({
      t: 'n',
      v: v / 100,
      z: '#,##0.00',
      ...(f ? { f } : {}),
    });
    for (const [date, [e, t, count]] of Array.from(days).sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const i = data.length + 1;
      const day = {
        t: 'n',
        v: Date.parse(date) / 86400000 + 25569,
        z: 'dd/mm/yy',
      };
      data.push(
        count
          ? [day, cell(e), cell(t), cell(e + t, 'B' + i + '+C' + i)]
          : [day],
      );
      totals[0] += e;
      totals[1] += t;
      totals[2] += e + t;
    }
    const end = data.length;
    data.push(
      [],
      [],
      [
        'TOTALES CONSOLIDADOS',
        ...['B', 'C', 'D'].map((c, i) =>
          cell(totals[i], 'SUM(' + c + '2:' + c + end + ')'),
        ),
      ],
    );
    const ws = XLSX.utils.aoa_to_sheet(data);
    ws['!cols'] = [26, 19, 21, 20].map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(book, ws, name);
  }
  if (global) sheet('Consolidado', rows);
  for (const [id, name] of Array.from(points))
    sheet(
      (id + ' ' + name.replace(/[\\/?*:\[\]']/g, ' ')).slice(0, 31),
      rows.filter((r) => r.punto === id),
    );
  return book;
}
export function descargarCaja(rows: Cuadre[], global: boolean) {
  XLSX.writeFile(
    libroCaja(rows, global),
    'Cuadres_' +
      rows[0].jornada +
      '_' +
      rows[rows.length - 1].jornada +
      '.xlsx',
  );
}

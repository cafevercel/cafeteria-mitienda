'use client';
import { useState, useEffect } from 'react';
import { Cuadre, descargarCaja, diferencia, estado } from '@/lib/cuadres';
import { Button } from '@/components/ui/button';
const fmt = (n: number) =>
  n.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
const fecha = (s: string) => s.split('-').reverse().join('/');
const hora = (s: string) =>
  new Date(s).toLocaleString('es-ES', { timeZone: 'America/Havana' });
const field =
  'mt-1 border rounded-lg bg-white p-2 text-base sm:text-sm min-h-11 w-full min-w-0 max-w-full';
async function request(url: string, body?: object) {
  const res = await fetch('/api/cuadres' + url, {
    cache: 'no-store',
    headers: {
      Authorization: 'Bearer ' + localStorage.getItem('token'),
      'Content-Type': 'application/json',
    },
    ...(body ? { method: 'PATCH', body: JSON.stringify(body) } : {}),
  });
  const data = await res.json();
  if (!res.ok) throw Error(data.error);
  return data;
}
export default function CuadresCaja({
  moderador,
  inventario,
}: {
  moderador: string;
  inventario?: { id: number; vendedor_id: number };
}) {
  const [point, setPoint] = useState('0'),
    [from, setFrom] = useState(''),
    [to, setTo] = useState('');
  const [filter, setFilter] = useState('');
  const [rows, setRows] = useState<Cuadre[]>([]),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(true);
  const [edit, setEdit] = useState<Cuadre | null>(null),
    [busy, setBusy] = useState(false),
    [refresh, reload] = useState(0);
  const url =
    '?moderador=' +
    encodeURIComponent(moderador) +
    (inventario
      ? '&inventario=' + inventario.id + '&punto=' + inventario.vendedor_id
      : '&desde=' + from + '&hasta=' + to);
  useEffect(() => {
    let live = true;
    setRows([]);
    setLoading(true);
    setEdit(null);
    setError('');
    setPoint('0');
    setFilter('');
    request(url)
      .then((data) => {
        if (live) setRows(data);
      })
      .catch((e) => {
        if (live) setError(e.message);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [url, refresh]);
  const puntos = Array.from(
    new Map(rows.map((r) => [String(r.punto), r.nombre])),
  );
  const shown = rows.filter(
    (r) =>
      (!filter || estado(r) === filter) &&
      (point === '0' || String(r.punto) === point),
  );
  const closed = shown;
  const sum = (f: (r: Cuadre) => number) =>
    closed.reduce((s, r) => s + f(r), 0);
  const cash = sum((r) => +r.efectivo),
    bank = sum((r) => +r.transferencia),
    expected = sum((r) => +r.sistema_ef + +r.sistema_tr);
  async function save(r: Cuadre) {
    setBusy(true);
    setError('');
    try {
      await request('', {
        moderador,
        punto: r.punto,
        jornada: r.jornada,
        efectivo: +r.efectivo,
        transferencia: +r.transferencia,
        nota: r.nota,
        version: r.cambios.length,
      });
      reload((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="min-w-0 space-y-3 text-sm text-slate-800 [overflow-wrap:anywhere]">
      {inventario ? (
        <h3 className="font-bold">Cuadres de caja del período</h3>
      ) : (
        <div className="grid grid-cols-1 min-[380px]:grid-cols-2 md:grid-cols-4 gap-2">
          <label className="min-w-0">
            Punto de venta
            <select
              className={field}
              value={point}
              onChange={(e) => {
                setEdit(null);
                setPoint(e.target.value);
              }}
            >
              <option value="0">Todos los puntos</option>
              {puntos.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="min-w-0">
            Estado
            <select
              className={field}
              value={filter}
              onChange={(e) => {
                setEdit(null);
                setFilter(e.target.value);
              }}
            >
              <option value="">Todos los estados</option>
              {['Cuadrado', 'Faltante', 'Sobrante'].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <label className="min-w-0">
            Desde
            <input
              type="date"
              className={field}
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label className="min-w-0">
            Hasta
            <input
              type="date"
              className={field}
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
        </div>
      )}
      <div className="flex flex-col sm:flex-row gap-2">
        {!inventario && (
          <Button
            className="min-h-11"
            variant="outline"
            onClick={() => {
              setFrom('');
              setTo('');
              reload((n) => n + 1);
            }}
          >
            Historial completo
          </Button>
        )}
        <Button
          className="min-h-11"
          variant="outline"
          disabled={loading || busy}
          onClick={() => reload((n) => n + 1)}
        >
          Actualizar
        </Button>
        <Button
          className="min-h-11 sm:ml-auto"
          disabled={!shown.length || loading || busy}
          onClick={() => descargarCaja(shown, !inventario && point === '0')}
        >
          Descargar Excel
        </Button>
      </div>
      {error && (
        <p role="alert" className="bg-red-50 rounded-lg p-3 text-red-800">
          {error}
        </p>
      )}
      {loading ? (
        <p>Consultando cuadres…</p>
      ) : !shown.length ? (
        error ? null : (
          <p className="py-6 text-center text-slate-500">
            Sin cuadres para esta selección.
          </p>
        )
      ) : (
        <>
          <p className="text-slate-600">
            {fecha(shown[0].jornada)} – {fecha(shown[shown.length - 1].jornada)}{' '}
            · {shown.length} {shown.length === 1 ? 'cierre' : 'cierres'}
          </p>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            {Object.entries({
              Sistema: expected,
              Efectivo: cash,
              Transferencias: bank,
              Recibido: cash + bank,
              Faltantes: sum((r) => Math.min(0, diferencia(r))),
              Sobrantes: sum((r) => Math.max(0, diferencia(r))),
              'Diferencia neta': cash + bank - expected,
            }).map(([k, v]) => (
              <div key={k} className="bg-slate-50 p-2 rounded text-xs">
                {k}
                <div
                  className={
                    'text-base font-bold ' + (v < 0 ? 'text-red-700' : '')
                  }
                >
                  $ {fmt(v)}
                </div>
              </div>
            ))}
          </div>

          <details open={!inventario}>
            <summary className="cursor-pointer font-semibold py-3">
              Detalle diario
            </summary>
            <div className="grid gap-3">
              {shown
                .slice()
                .reverse()
                .map((r) => {
                  const editing =
                    edit?.punto === r.punto && edit.jornada === r.jornada;
                  return (
                    <article
                      key={r.jornada + '-' + r.punto}
                      className="min-w-0 rounded-xl border p-3 space-y-3"
                    >
                      <div className="flex flex-wrap justify-between gap-2 items-center">
                        <div>
                          <strong>{r.nombre}</strong>
                          <p className="text-xs text-slate-500">
                            {hora(r.cierre!)}
                          </p>
                        </div>
                        <span
                          className={
                            'rounded-md px-2 py-1 font-semibold ' +
                            (diferencia(r) < 0
                              ? 'bg-red-50 text-red-800'
                              : diferencia(r) > 0
                                ? 'bg-amber-50 text-amber-900'
                                : 'bg-emerald-50 text-emerald-800')
                          }
                        >
                          {estado(r)} · $ {fmt(diferencia(r))}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        <div>
                          Efectivo
                          <p className="font-semibold">$ {fmt(+r.efectivo)}</p>
                        </div>
                        <div>
                          Transferencia
                          <p className="font-semibold">
                            $ {fmt(+r.transferencia)}
                          </p>
                        </div>
                        <div>
                          Total recibido
                          <p className="font-semibold">
                            $ {fmt(+r.efectivo + +r.transferencia)}
                          </p>
                        </div>
                      </div>
                      {r.revision?.length ? (
                        <details className="text-amber-800">
                          <summary className="cursor-pointer">
                            Por revisar ({r.revision.length})
                          </summary>
                          {r.revision.map((x) => (
                            <p key={x.referencia}>
                              {x.fecha.replace('T', ' ')} · Producto #
                              {x.producto} × {x.cantidad}
                            </p>
                          ))}
                        </details>
                      ) : null}
                      <details className="text-sm space-y-2">
                        <summary className="cursor-pointer text-indigo-800 py-2">
                          Ver cierre y observaciones
                        </summary>
                        <p>
                          Jornada del {fecha(r.jornada)} · {r.moderador}
                        </p>
                        <p>
                          Efectivo registrado $ {fmt(+r.sistema_ef)} ·
                          Diferencia $ {fmt(+r.efectivo - +r.sistema_ef)}
                        </p>
                        <p>
                          Transferencias registradas $ {fmt(+r.sistema_tr)} ·
                          Diferencia $ {fmt(+r.transferencia - +r.sistema_tr)}
                        </p>
                        {(+r.ef !== +r.sistema_ef ||
                          +r.tr !== +r.sistema_tr) && (
                          <p className="text-amber-800">
                            Ventas actualizadas tras el cierre · Efectivo {r.ef}{' '}
                            · Transferencia {r.tr}
                          </p>
                        )}
                        <p>{r.nota}</p>
                        {r.cambios.map((c, i) => (
                          <p key={i}>
                            Antes de la edición de #{c.admin} · {hora(c.fecha)}{' '}
                            · {c.efectivo} / {c.transferencia} · {c.nota}
                          </p>
                        ))}
                      </details>
                      {!inventario &&
                        (editing && edit ? (
                          <form
                            className="grid gap-2 sm:grid-cols-2"
                            onSubmit={(e) => {
                              e.preventDefault();
                              save(edit);
                            }}
                          >
                            {(['efectivo', 'transferencia'] as const).map(
                              (k) => (
                                <label key={k} className="min-w-0 capitalize">
                                  {k}
                                  <input
                                    type="number"
                                    inputMode="decimal"
                                    required
                                    min="0"
                                    step="0.01"
                                    className={field}
                                    value={edit[k]}
                                    onChange={(e) =>
                                      setEdit({ ...edit, [k]: e.target.value })
                                    }
                                  />
                                </label>
                              ),
                            )}
                            <label className="sm:col-span-2">
                              Observación
                              <textarea
                                className={field}
                                maxLength={500}
                                value={edit.nota}
                                onChange={(e) =>
                                  setEdit({ ...edit, nota: e.target.value })
                                }
                              />
                            </label>
                            <Button className="min-h-11" disabled={busy}>
                              Guardar corrección
                            </Button>
                            <Button
                              type="button"
                              className="min-h-11"
                              variant="outline"
                              disabled={busy}
                              onClick={() => setEdit(null)}
                            >
                              Cancelar
                            </Button>
                          </form>
                        ) : (
                          <Button
                            className="min-h-11 w-full sm:w-auto"
                            variant="outline"
                            disabled={busy}
                            onClick={() => setEdit(r)}
                          >
                            Editar cuadre
                          </Button>
                        ))}
                    </article>
                  );
                })}
            </div>
          </details>
        </>
      )}
    </section>
  );
}

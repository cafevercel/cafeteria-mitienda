'use client';
import { useState, useEffect } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Banknote,
  Calendar,
  CheckCircle2,
  ChevronDown,
  Clock,
  CreditCard,
  Download,
  Edit3,
  FileText,
  History,
  RefreshCw,
  Store,
  Trash2,
  TrendingUp,
  UserCheck,
  Wallet,
} from 'lucide-react';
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
  'mt-1.5 border border-slate-200 rounded-lg bg-white px-3 py-2 text-base sm:text-sm min-h-10 w-full min-w-0 max-w-full text-slate-800 focus:outline-none focus:ring-2 focus:ring-orange-400/40 focus:border-orange-400 transition-colors';

async function request(url: string, body?: object, method?: string) {
  const res = await fetch('/api/cuadres' + url, {
    cache: 'no-store',
    headers: {
      Authorization: 'Bearer ' + localStorage.getItem('token'),
      'Content-Type': 'application/json',
    },
    ...(body ? { method: method || 'PATCH', body: JSON.stringify(body) } : {}),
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
  const [point, setPoint] = useState('0');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [filter, setFilter] = useState('');
  const [rows, setRows] = useState<Cuadre[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [edit, setEdit] = useState<Cuadre | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refresh, reload] = useState(0);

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
    setConfirmDelete(null);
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
    async function remove(r: Cuadre) {
    setBusy(true);
    setError('');
    try {
      await request(
        '',
        {
          moderador,
          punto: r.punto,
          jornada: r.jornada,
        },
        'DELETE',
      );
      setConfirmDelete(null);
      if (edit?.punto === r.punto && edit.jornada === r.jornada) {
        setEdit(null);
      }
      reload((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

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
  const cash = sum((r) => +r.efectivo);
  const bank = sum((r) => +r.transferencia);
  const expected = sum((r) => +r.sistema_ef + +r.sistema_tr);
  const faltantes = sum((r) => Math.min(0, diferencia(r)));
  const sobrantes = sum((r) => Math.max(0, diferencia(r)));
  const neta = cash + bank - expected;

  async function aprobar(r: Cuadre, referencia: string) {
    setBusy(true);
    setError('');
    try {
      await request('', { accion: 'aprobar', moderador, punto: r.punto, jornada: r.jornada, referencia }, 'POST');
      reload(n => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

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

  async function remove(r: Cuadre) {
    setBusy(true);
    setError('');
    try {
      await request(
        '',
        {
          moderador,
          punto: r.punto,
          jornada: r.jornada,
        },
        'DELETE',
      );
      setConfirmDelete(null);
      if (edit?.punto === r.punto && edit.jornada === r.jornada) {
        setEdit(null);
      }
      reload((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="min-w-0 space-y-5 text-sm text-slate-800 [overflow-wrap:anywhere]">
      {/* Filtros y acciones */}
      <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 sm:p-4 space-y-3.5">
        {inventario ? (
          <div className="flex items-center gap-2">
            <Wallet className="w-4 h-4 text-orange-600 shrink-0" />
            <h3 className="font-bold text-slate-900 text-base">
              Cuadres de caja del período
            </h3>
          </div>
        ) : (
          <div className="grid grid-cols-1 min-[420px]:grid-cols-2 lg:grid-cols-4 gap-3">
            <label className="min-w-0 block">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 uppercase tracking-wide">
                <Store className="w-3.5 h-3.5 text-slate-400" />
                Punto de venta
              </span>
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

            <label className="min-w-0 block">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 uppercase tracking-wide">
                <CheckCircle2 className="w-3.5 h-3.5 text-slate-400" />
                Estado
              </span>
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

            <label className="min-w-0 block">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 uppercase tracking-wide">
                <Calendar className="w-3.5 h-3.5 text-slate-400" />
                Desde
              </span>
              <input
                type="date"
                className={field}
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </label>

            <label className="min-w-0 block">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 uppercase tracking-wide">
                <Calendar className="w-3.5 h-3.5 text-slate-400" />
                Hasta
              </span>
              <input
                type="date"
                className={field}
                value={to}
                onChange={(e) => setTo(e.target.value)}
              />
            </label>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          {!inventario && (
            <Button
              size="sm"
              className="min-h-9 bg-white"
              variant="outline"
              onClick={() => {
                setFrom('');
                setTo('');
                reload((n) => n + 1);
              }}
            >
              <History className="w-4 h-4 mr-1.5 text-slate-500" />
              Historial completo
            </Button>
          )}
          <Button
            size="sm"
            className="min-h-9 bg-white"
            variant="outline"
            disabled={loading || busy}
            onClick={() => reload((n) => n + 1)}
          >
            <RefreshCw
              className={`w-4 h-4 mr-1.5 text-slate-500 ${loading ? 'animate-spin' : ''}`}
            />
            Actualizar
          </Button>
          <Button
            size="sm"
            className="min-h-9 sm:ml-auto bg-emerald-600 hover:bg-emerald-700 text-white"
            disabled={!shown.length || loading || busy}
            onClick={() => descargarCaja(shown, !inventario && point === '0')}
          >
            <Download className="w-4 h-4 mr-1.5" />
            Descargar Excel
          </Button>
        </div>
      </div>

      {/* Error */}
      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 bg-red-50 border border-red-200 rounded-xl p-3.5 text-red-800"
        >
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-600" />
          <p className="text-sm font-medium">{error}</p>
        </div>
      )}

      {/* Estado de carga o vacío */}
      {loading ? (
        <div className="py-10 flex flex-col items-center justify-center gap-2 text-slate-500">
          <RefreshCw className="w-5 h-5 animate-spin text-orange-500" />
          <p className="text-sm">Consultando cuadres…</p>
        </div>
      ) : !shown.length ? (
        error ? null : (
          <div className="py-10 px-4 text-center rounded-xl border border-dashed border-slate-200 bg-slate-50/50 text-slate-500">
            <Wallet className="w-7 h-7 mx-auto mb-2 text-slate-300" />
            <p className="font-medium text-slate-600">
              Sin cuadres para esta selección
            </p>
            <p className="text-xs text-slate-400 mt-1">
              Prueba cambiando el punto de venta, el estado o el rango de
              fechas.
            </p>
          </div>
        )
      ) : (
        <>
          {/* Resumen del período */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 px-1">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
                <Calendar className="w-3.5 h-3.5 text-slate-400" />
                <span>
                  Período:{' '}
                  <strong className="text-slate-700">
                    {fecha(shown[0].jornada)}
                  </strong>{' '}
                  –{' '}
                  <strong className="text-slate-700">
                    {fecha(shown[shown.length - 1].jornada)}
                  </strong>
                </span>
              </div>
              <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
                {shown.length} {shown.length === 1 ? 'cierre' : 'cierres'}
              </span>
            </div>

            {/* Tarjetas de totales */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <span className="text-xs font-medium text-slate-500">
                  Ventas del sistema
                </span>
                <div className="text-base sm:text-lg font-bold text-slate-900 mt-0.5">
                  $ {fmt(expected)}
                </div>
              </div>

              <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-3">
                <span className="flex items-center gap-1 text-xs font-medium text-emerald-700">
                  <Banknote className="w-3.5 h-3.5" />
                  Efectivo recibido
                </span>
                <div className="text-base sm:text-lg font-bold text-emerald-900 mt-0.5">
                  $ {fmt(cash)}
                </div>
              </div>

              <div className="rounded-xl border border-blue-200 bg-blue-50/40 p-3">
                <span className="flex items-center gap-1 text-xs font-medium text-blue-700">
                  <CreditCard className="w-3.5 h-3.5" />
                  Transferencias
                </span>
                <div className="text-base sm:text-lg font-bold text-blue-900 mt-0.5">
                  $ {fmt(bank)}
                </div>
              </div>

              <div className="rounded-xl border border-orange-200 bg-orange-50/50 p-3">
                <span className="text-xs font-semibold text-orange-800">
                  Total recibido
                </span>
                <div className="text-base sm:text-lg font-extrabold text-orange-950 mt-0.5">
                  $ {fmt(cash + bank)}
                </div>
              </div>
            </div>

            {/* Fila de diferencias */}
            <div className="grid grid-cols-3 gap-2.5">
              <div className="rounded-xl border border-red-100 bg-red-50/50 px-3 py-2.5">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-red-700">
                  Faltantes
                </span>
                <div className="text-sm sm:text-base font-bold text-red-700 mt-0.5">
                  $ {fmt(faltantes)}
                </div>
              </div>

              <div className="rounded-xl border border-amber-100 bg-amber-50/50 px-3 py-2.5">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-amber-800">
                  Sobrantes
                </span>
                <div className="text-sm sm:text-base font-bold text-amber-800 mt-0.5">
                  $ {fmt(sobrantes)}
                </div>
              </div>

              <div
                className={`rounded-xl border px-3 py-2.5 ${
                  neta < 0
                    ? 'border-red-200 bg-red-50'
                    : neta > 0
                      ? 'border-emerald-200 bg-emerald-50'
                      : 'border-slate-200 bg-slate-50'
                }`}
              >
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                  Diferencia neta
                </span>
                <div
                  className={`text-sm sm:text-base font-extrabold mt-0.5 ${
                    neta < 0
                      ? 'text-red-700'
                      : neta > 0
                        ? 'text-emerald-700'
                        : 'text-slate-800'
                  }`}
                >
                  $ {fmt(neta)}
                </div>
              </div>
            </div>
          </div>

          {/* Detalle diario */}
          <details open={!inventario} className="group">
            <summary className="cursor-pointer list-none flex items-center justify-between py-2.5 px-1 font-bold text-slate-800 border-b border-slate-200">
              <span>Detalle diario ({shown.length})</span>
              <ChevronDown className="w-4 h-4 text-slate-500 transition-transform group-open:rotate-180" />
            </summary>

            <div className="grid gap-3 pt-3">
              {shown
                .slice()
                .reverse()
                .map((r) => {
                  const editing =
                    edit?.punto === r.punto && edit.jornada === r.jornada;
                  const diff = diferencia(r);
                  const sysTotal = +r.sistema_ef + +r.sistema_tr;
                  const recTotal = +r.efectivo + +r.transferencia;
                  const diffEf = +r.efectivo - +r.sistema_ef;
                  const diffTr = +r.transferencia - +r.sistema_tr;

                  async function remove(r: Cuadre) {
    setBusy(true);
    setError('');
    try {
      await request(
        '',
        {
          moderador,
          punto: r.punto,
          jornada: r.jornada,
        },
        'DELETE',
      );
      setConfirmDelete(null);
      if (edit?.punto === r.punto && edit.jornada === r.jornada) {
        setEdit(null);
      }
      reload((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
                    <article
                      key={r.jornada + '-' + r.punto}
                      className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 space-y-3.5 shadow-sm"
                    >
                      {/* Cabecera de la tarjeta */}
                      <div className="flex flex-wrap justify-between gap-2 items-start border-b border-slate-100 pb-3">
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2">
                            <Store className="w-4 h-4 text-orange-600 shrink-0" />
                            <strong className="text-base text-slate-900">
                              {r.nombre}
                            </strong>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                            <span className="inline-flex items-center gap-1">
                              <Calendar className="w-3 h-3" />
                              Jornada {fecha(r.jornada)}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <Clock className="w-3 h-3" />
                              Cerrado: {hora(r.cierre!)}
                            </span>
                            {r.moderador && (
                              <span className="inline-flex items-center gap-1">
                                <UserCheck className="w-3 h-3" />
                                {r.moderador}
                              </span>
                            )}
                          </div>
                        </div>

                        <span
                          className={
                            'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold border ' +
                            (diff < 0
                              ? 'bg-red-50 text-red-700 border-red-200'
                              : diff > 0
                                ? 'bg-amber-50 text-amber-800 border-amber-200'
                                : 'bg-emerald-50 text-emerald-700 border-emerald-200')
                          }
                        >
                          {diff < 0 ? (
                            <AlertTriangle className="w-3.5 h-3.5" />
                          ) : diff > 0 ? (
                            <TrendingUp className="w-3.5 h-3.5" />
                          ) : (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          )}
                          {estado(r)} · $ {fmt(Math.abs(diff))}
                        </span>
                      </div>

                      {/* Comparativa clara: Recibido vs Sistema */}
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        <div className="rounded-lg bg-slate-50 p-2.5 border border-slate-100">
                          <div className="text-xs text-slate-500 font-medium">
                            Efectivo (Recibido / Sist.)
                          </div>
                          <div className="mt-1 flex items-baseline justify-between gap-2">
                            <span className="font-bold text-slate-900">
                              $ {fmt(+r.efectivo)}
                            </span>
                            <span className="text-xs text-slate-500">
                              / $ {fmt(+r.sistema_ef)}
                            </span>
                          </div>
                          <div
                            className={`text-[11px] font-semibold mt-0.5 ${
                              diffEf < 0
                                ? 'text-red-600'
                                : diffEf > 0
                                  ? 'text-amber-700'
                                  : 'text-emerald-700'
                            }`}
                          >
                            Dif: $ {fmt(diffEf)}
                          </div>
                        </div>

                        <div className="rounded-lg bg-slate-50 p-2.5 border border-slate-100">
                          <div className="text-xs text-slate-500 font-medium">
                            Transf. (Recibido / Sist.)
                          </div>
                          <div className="mt-1 flex items-baseline justify-between gap-2">
                            <span className="font-bold text-slate-900">
                              $ {fmt(+r.transferencia)}
                            </span>
                            <span className="text-xs text-slate-500">
                              / $ {fmt(+r.sistema_tr)}
                            </span>
                          </div>
                          <div
                            className={`text-[11px] font-semibold mt-0.5 ${
                              diffTr < 0
                                ? 'text-red-600'
                                : diffTr > 0
                                  ? 'text-amber-700'
                                  : 'text-emerald-700'
                            }`}
                          >
                            Dif: $ {fmt(diffTr)}
                          </div>
                        </div>

                        <div className="rounded-lg bg-orange-50/60 p-2.5 border border-orange-100">
                          <div className="text-xs text-orange-800 font-medium">
                            Total recibido / Sistema
                          </div>
                          <div className="mt-1 flex items-baseline justify-between gap-2">
                            <span className="font-extrabold text-orange-950">
                              $ {fmt(recTotal)}
                            </span>
                            <span className="text-xs text-orange-700">
                              / $ {fmt(sysTotal)}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Nota si existe */}
                      {r.nota ? (
                        <div className="flex items-start gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700 border border-slate-100">
                          <FileText className="w-3.5 h-3.5 text-slate-400 mt-0.5 shrink-0" />
                          <p className="leading-relaxed">{r.nota}</p>
                        </div>
                      ) : null}

                      {/* Ventas por revisar */}
                      {r.revision?.length ? (
                        <details className="rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-xs text-amber-900">
                          <summary className="cursor-pointer font-semibold flex items-center gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                            Ventas por revisar ({r.revision.length})
                          </summary>
                          <div className="mt-2 space-y-1 border-t border-amber-200/60 pt-2">
                            {r.revision.map((x) => (
                              <div key={x.referencia} className="flex flex-wrap items-center justify-between gap-2 py-1">
                                <span>{x.fecha.replace('T', ' ')} · {x.nombre || 'Producto eliminado'} × {x.cantidad}</span>
                                {x.completa ? (
                                  <Button size="sm" disabled={busy} onClick={() => aprobar(r, x.referencia)}>
                                    Aprobar venta
                                  </Button>
                                ) : <span>Sincroniza desde el dispositivo de origen para recuperar el detalle.</span>}
                              </div>
                            ))}
                          </div>
                        </details>
                      ) : null}

                      {/* Actualizaciones tras el cierre o historial de ediciones */}
                      {(+r.ef !== +r.sistema_ef ||
                        +r.tr !== +r.sistema_tr ||
                        r.cambios.length > 0) && (
                        <details className="rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2 text-xs text-slate-700">
                          <summary className="cursor-pointer font-semibold text-indigo-700 py-0.5">
                            Historial de cambios y ajustes
                            {r.cambios.length > 0
                              ? ` (${r.cambios.length})`
                              : ''}
                          </summary>
                          <div className="mt-2 space-y-1.5 border-t border-slate-200 pt-2">
                            {(+r.ef !== +r.sistema_ef ||
                              +r.tr !== +r.sistema_tr) && (
                              <p className="text-amber-800 font-medium">
                                Ventas actualizadas tras el cierre · Efectivo $
                                {fmt(+r.ef)} · Transferencia $ {fmt(+r.tr)}
                              </p>
                            )}
                            {r.cambios.map((c, i) => (
                              <p key={i} className="text-slate-600">
                                Edición #{i + 1} (Admin #{c.admin} ·{' '}
                                {hora(c.fecha)}): antes Efectivo ${c.efectivo} /
                                Transf. ${c.transferencia}
                                {c.nota ? ` · "${c.nota}"` : ''}
                              </p>
                            ))}
                          </div>
                        </details>
                      )}

                      {/* Edición y borrado */}
                      {!inventario &&
                        (editing && edit ? (
                          <form
                            className="grid gap-3 sm:grid-cols-2 rounded-xl border border-orange-200 bg-orange-50/30 p-3.5"
                            onSubmit={(e) => {
                              e.preventDefault();
                              save(edit);
                            }}
                          >
                            {(['efectivo', 'transferencia'] as const).map(
                              (k) => (
                                <label
                                  key={k}
                                  className="min-w-0 block text-xs font-semibold text-slate-700 capitalize"
                                >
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
                            <label className="sm:col-span-2 block text-xs font-semibold text-slate-700">
                              Observación
                              <textarea
                                className={field}
                                rows={2}
                                maxLength={500}
                                value={edit.nota}
                                onChange={(e) =>
                                  setEdit({ ...edit, nota: e.target.value })
                                }
                              />
                            </label>
                            <div className="sm:col-span-2 flex flex-wrap gap-2">
                              <Button
                                size="sm"
                                className="min-h-10 bg-orange-600 hover:bg-orange-700 text-white"
                                disabled={busy}
                              >
                                Guardar corrección
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                className="min-h-10 bg-white"
                                variant="outline"
                                disabled={busy}
                                onClick={() => setEdit(null)}
                              >
                                Cancelar
                              </Button>
                            </div>
                          </form>
                        ) : confirmDelete === r.jornada + '-' + r.punto ? (
                          <div className="pt-1 flex flex-wrap items-center gap-2 rounded-lg border border-red-200 bg-red-50/60 p-2.5">
                            <span className="text-xs font-medium text-red-800 mr-auto">
                              ¿Eliminar este cuadre? El punto volverá a quedar abierto para esa jornada.
                            </span>
                            <Button
                              size="sm"
                              className="min-h-9 bg-red-600 hover:bg-red-700 text-white"
                              disabled={busy}
                              onClick={() => remove(r)}
                            >
                              <Trash2 className="w-3.5 h-3.5 mr-1.5" />
                              Confirmar borrado
                            </Button>
                            <Button
                              size="sm"
                              className="min-h-9 bg-white"
                              variant="outline"
                              disabled={busy}
                              onClick={() => setConfirmDelete(null)}
                            >
                              Cancelar
                            </Button>
                          </div>
                        ) : (
                          <div className="pt-1 flex flex-wrap items-center gap-2">
                            <Button
                              size="sm"
                              className="min-h-9 w-full sm:w-auto"
                              variant="outline"
                              disabled={busy}
                              onClick={() => {
                                setConfirmDelete(null);
                                setEdit(r);
                              }}
                            >
                              <Edit3 className="w-3.5 h-3.5 mr-1.5 text-slate-500" />
                              Editar cuadre
                            </Button>
                            <Button
                              size="sm"
                              className="min-h-9 w-full sm:w-auto border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
                              variant="outline"
                              disabled={busy}
                              onClick={() =>
                                setConfirmDelete(r.jornada + '-' + r.punto)
                              }
                            >
                              <Trash2 className="w-3.5 h-3.5 mr-1.5" />
                              Borrar
                            </Button>
                          </div>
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

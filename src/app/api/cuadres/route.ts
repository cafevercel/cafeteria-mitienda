import { NextRequest, NextResponse } from 'next/server';
import jwt from 'jsonwebtoken';
import { registrarTransferencia, registrarVenta } from '@/lib/registrarVenta';
import { query, transaction } from '@/lib/db';

export const dynamic = 'force-dynamic';
const fail = (error: string, status = 400) =>
  NextResponse.json({ error }, { status });
const money = (v: unknown) =>
  typeof v === 'number' &&
  Number.isFinite(v) &&
  /^\d{1,12}(\.\d{1,2})?$/.test(String(v));
function date(v: string) {
  return (
    /^\d{4}-\d\d-\d\d$/.test(v) &&
    Number.isFinite(Date.parse(v)) &&
    new Date(v).toISOString().startsWith(v)
  );
}
async function handle(req: NextRequest) {
  const start = Date.now();
  const ref = req.nextUrl.searchParams.get('trace') || '';
  const trace = /^[a-z0-9-]{5,40}$/i.test(ref) ? ref : crypto.randomUUID();
  const context = { trace, method: req.method, conToken: req.headers.has('authorization') };
  console.info('[Caja] Solicitud', context);
  const response = await processCaja(req, trace);
  response.headers.set('X-Caja-Trace', trace);
  const log = response.ok ? console.info : console.warn;
  log('[Caja] Respuesta', { ...context, status: response.status, ms: Date.now() - start });
  return response;
}

async function processCaja(req: NextRequest, trace: string) {
  const secret = process.env.JWT_SECRET;
  if (!secret) return fail('Falta configurar JWT_SECRET', 503);
  let actor: jwt.JwtPayload;
  try {
    actor = jwt.verify(
      (req.headers.get('authorization') || '').replace(/^Bearer /, ''),
      secret,
      { algorithms: ['HS256'], ignoreExpiration: true },
    ) as jwt.JwtPayload;
  } catch (error) {
    console.warn('[Caja] Autenticación', { trace, motivo: error instanceof Error ? error.name : 'JWT' });
    return fail('Inicia sesión nuevamente', 401);
  }
  const id = Number(actor.usuarioId ?? actor.id);
  const role = actor.rol;
  if (
    !Number.isSafeInteger(id) ||
    !['Almacen', 'Moderador', 'Vendedor'].includes(role)
  )
    return fail('Sin acceso', 403);
  try {
    const params = req.nextUrl.searchParams;
    const read = req.method === 'GET';
    const b = read ? {} : await req.json();
    const p = Number(read ? params.get('punto') : b.punto);
    if (
      !Number.isSafeInteger(p) ||
      p < 0 ||
      (!p && (!read || role !== 'Almacen'))
    )
      return fail('Punto inválido');
    const user = await query(
      'SELECT 1 FROM usuarios WHERE id=$1 AND rol=$2 AND activo IS NOT FALSE',
      [id, role],
    );
    if (!user.rows.length) return fail('Sin acceso', 403);
    if (read && role !== 'Almacen') {
      if (role === 'Vendedor' && p !== id) return fail('Sin acceso', 403);
      const {
        rows: [state],
      } = await query(
        `with dia as (select jornada_caja() d)
 select d::text jornada,c.punto is not null cerrada,
 ((d+1)+time '06:00') at time zone 'America/Havana' apertura
 from dia left join cuadres_caja c on c.punto=$1 and c.jornada=d`,
        [p],
      );
      if (role === 'Vendedor') return NextResponse.json(state);
      const {
        rows: [info],
      } = await query(
        `select v.ef,v.tr,c.efectivo,c.transferencia,c.nota,c.sistema_ef,c.sistema_tr,
 (select json_agg(h order by h.jornada desc) from (
 select jornada::text,efectivo,transferencia,efectivo+transferencia-sistema_ef-sistema_tr diferencia
 from cuadres_caja where punto=$1 and jornada<$2 order by jornada desc limit 7
 ) h) recientes
 from ventas_caja($1,$2) v left join cuadres_caja c on c.punto=$1 and c.jornada=$2`,
        [p, state.jornada],
      );
      return NextResponse.json({
        ...state,
        ...info,
        cerrada: info.efectivo != null,
      });
    }
    const mod = Number(read ? params.get('moderador') : b.moderador);
    if (role === 'Almacen' && (!Number.isSafeInteger(mod) || mod < 1))
      return fail('Selecciona un moderador');
    if (read) {
      let from = params.get('desde') || null,
        to = params.get('hasta') || null;
      if (
        (from && !date(from)) ||
        (to && !date(to)) ||
        (from && to && from > to)
      )
        return fail('Revisa el período');
      const inv = params.get('inventario');
      if (inv) {
        const {
          rows: [range],
        } = await query(
          `select ((i.fecha::timestamptz at time zone 'America/Havana')-interval '6 hours')::date::text hasta,
 (select (((a.fecha::timestamptz at time zone 'America/Havana')-interval '6 hours')::date+1)::text from inventarios_fisicos a
 where a.vendedor_id=i.vendedor_id and a.fecha<i.fecha order by a.fecha desc limit 1) desde
 from inventarios_fisicos i where i.id=$1 and i.vendedor_id=$2 and i.moderador_id=$3`,
          [inv, p, mod],
        );
        if (!range) return fail('Inventario inválido');
        to = range.hasta;
        from =
          range.desde && range.desde > range.hasta ? range.hasta : range.desde;
      }
      const { rows } = await query(
        `select u.id punto,u.nombre,c.jornada::text jornada,c.cierre,c.efectivo,c.transferencia,c.sistema_ef,c.sistema_tr,c.nota,c.cambios,
 (select json_agg(json_build_object('fecha',x.fecha,'producto',x.producto,'nombre',coalesce(prod.nombre,x.datos->>'nombre'),'completa',x.datos is not null,'cantidad',x.cantidad,'referencia',x.referencia))
 from ventas_revision_caja x left join productos prod on prod.id=x.producto where x.venta_id is null and x.punto=c.punto and x.jornada=c.jornada) revision,
 m.nombre moderador,v.ef,v.tr,c.jornada=jornada_caja() actual
 from cuadres_caja c
 join usuarios u on u.id=c.punto
 join usuarios m on m.id=c.moderador
 cross join lateral ventas_caja(c.punto,c.jornada) v
 where ($1::int=0 or c.punto=$1) and c.moderador=$4
 and ($2::date is null or c.jornada >= $2) and ($3::date is null or c.jornada <= $3)
 order by c.jornada,u.nombre`,
        [p, from, to, mod],
      );
      return NextResponse.json(rows);
    }
    const { jornada, efectivo, transferencia, nota = '', ef, tr } = b;
    if (req.method === 'POST' && b.accion === 'aprobar') {
      if (role !== 'Almacen') return fail('Sin acceso', 403);
      if (!date(jornada) || typeof b.referencia !== 'string' || !b.referencia) return fail('Revisa la venta seleccionada');
      try {
        return await transaction(async q => {
          await q('SELECT pg_advisory_xact_lock(6060,$1::integer)', [p]);
          const { rows: [r] } = await q(
            `select r.*, r.fecha::text fecha_local from ventas_revision_caja r
             join cuadres_caja c using(punto,jornada)
             where r.punto=$1 and r.jornada=$2 and r.referencia=$3 and c.moderador=$4 for update of c,r`,
            [p, jornada, b.referencia, mod],
          );
          if (!r) return fail('Venta por revisar no encontrada', 404);
          if (r.venta_id) return NextResponse.json({ ok: true });
          if (!r.datos) return fail('Sincroniza desde el dispositivo de origen para recuperar el detalle de la venta', 409);
          await q("select set_config('caja.aprobar_referencia',$1,true)", [r.referencia]);
          const transfers = new Map<string, number>();
          if (r.transferencia) {
            const saved = await registrarTransferencia(q, p, r.transferencia);
            transfers.set(r.transferencia.numeroTransaccion, saved.server_id);
          }
          const sale = { ...r.datos, uuid: r.referencia, fecha: r.fecha_local, productoId: r.producto, cantidad: Number(r.cantidad) };
          const saved = await registrarVenta(q, p, sale, transfers, true);
          await q(`update ventas_revision_caja set venta_id=$4,transferencia_id=$5,aprobado_por=$6
                   where punto=$1 and jornada=$2 and referencia=$3`,
                  [p, jornada, r.referencia, saved.server_id, saved.transferencia_id, id]);
          return NextResponse.json({ ok: true });
        });
      } catch (error) {
        if (error instanceof Error && /^(Stock insuficiente|Producto no encontrado|Cantidad inválida|Revisa las cantidades|Datos de transferencia)/.test(error.message)) return fail(error.message, 409);
        throw error;
      }
    }
    if (req.method === 'DELETE' && role === 'Almacen') {
      if (!date(jornada)) return fail('Jornada inválida');
      const result = await query(
        `with del_rev as (
          delete from ventas_revision_caja where punto=$1 and jornada=$2
        )
        delete from cuadres_caja where punto=$1 and jornada=$2 and moderador=$3 returning punto`,
        [p, jornada, mod],
      );
      return result.rows.length
        ? NextResponse.json({ ok: true })
        : fail('Cuadre no encontrado', 404);
    }
    if (
      !date(jornada) ||
      !money(efectivo) ||
      !money(transferencia) ||
      typeof nota !== 'string' ||
      nota.length > 500
    )
      return fail('Revisa los importes y la observación');
    if (req.method === 'POST' && role === 'Moderador') {
      if (!money(ef) || !money(tr)) return fail('Actualiza los totales');
      const {
        rows: [r],
      } = await query('SELECT cerrar_caja($1,$2,$3,$4,$5,$6,$7,$8) ok', [
        p,
        jornada,
        id,
        efectivo,
        transferencia,
        nota,
        ef,
        tr,
      ]);
      return r.ok
        ? NextResponse.json({ ok: true })
        : fail(
            'La jornada, el estado o las ventas cambiaron. Actualiza el cuadre.',
            409,
          );
    }
    if (req.method === 'PATCH' && role === 'Almacen') {
      const result = await query(
        `update cuadres_caja set cambios=cambios||jsonb_build_object('admin',$3::int,'fecha',now(),'efectivo',efectivo,'transferencia',transferencia,'nota',nota),
 efectivo=$4,transferencia=$5,nota=$6 where punto=$1 and jornada=$2 and jsonb_array_length(cambios)=$7 and moderador=$8 returning punto`,
        [p, jornada, id, efectivo, transferencia, nota, b.version, mod],
      );
      return result.rows.length
        ? NextResponse.json({ ok: true })
        : fail('Actualiza el historial antes de editar', 409);
    }
    return fail('Sin acceso', 403);
  } catch (err) {
    console.error('[Caja] Error interno', { trace, codigo: (err as {code?: string})?.code, tipo: err instanceof Error ? err.name : 'Error' });
    if (['42P01', '42883'].includes((err as { code?: string }).code || ''))
      return fail(
        'Falta aplicar la migración de cuadres de caja en la base de datos.',
        503,
      );
    return fail('No se pudo procesar el cuadre', 500);
  }
}
export { handle as GET, handle as POST, handle as PATCH, handle as DELETE };

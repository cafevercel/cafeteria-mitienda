import { NextRequest, NextResponse } from 'next/server';
import jwt from 'jsonwebtoken';
import { query, transaction } from '@/lib/db';
import { registrarTransferencia, registrarVenta } from '@/lib/registrarVenta';

export const dynamic = 'force-dynamic';
const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

async function handle(req: NextRequest) {
  const secret = process.env.JWT_SECRET;
  if (!secret) return fail('Falta configurar la sesión web', 503);
  let actor: jwt.JwtPayload;
  try {
    actor = jwt.verify((req.headers.get('authorization') || '').replace(/^Bearer /, ''), secret,
      { algorithms: ['HS256'] }) as jwt.JwtPayload;
    if (actor.aud === undefined) {
      // Las sesiones anteriores comparten formato con las del escáner.
      if (req.headers.get('sec-fetch-site') !== 'same-origin') {
        return fail('Abre la página del vendedor para registrar la venta.', 403);
      }
    } else if (actor.aud !== 'vendedor-web') {
      return fail('La sesión no corresponde a la web del vendedor.', 401);
    }
  } catch {
    return fail('Vuelve a iniciar sesión en la web como empleado.', 401);
  }
  const punto = Number(req.nextUrl.searchParams.get('punto'));
  if (actor.rol !== 'Vendedor' || Number(actor.usuarioId) !== punto) return fail('Punto de venta incorrecto', 403);
  const empleado = await query(`select 1 from empleados e join usuarios u on u.id=e.usuario_id
    where e.id=$1 and u.id=$2 and e.activo and u.activo is not false and u.rol='Vendedor'`, [actor.empleadoId, punto]);
  if (!empleado.rows.length) return fail('Empleado o punto inactivo', 403);
  if (req.method === 'GET') {
    const pendientes = await query(`select r.referencia as id_local,r.jornada::text jornada,r.fecha::text fecha,
      coalesce(p.nombre,r.datos->>'nombre','Producto eliminado') nombre,r.cantidad,r.datos->>'metodoPago' as "metodoPago",
      r.datos is not null as completa from ventas_revision_caja r left join productos p on p.id=r.producto
      where r.punto=$1 and r.venta_id is null order by r.fecha,r.referencia`, [punto]);
    return NextResponse.json(pendientes.rows);
  }
  const item = await req.json();
  if (typeof item?.id_local !== 'string' || !item.id_local) return fail('Falta la referencia de venta', 400);
  try {
    return await transaction(async q => {
      await q('select pg_advisory_xact_lock(6060,$1::int)', [punto]);
      const {rows:[revision]} = await q(`select *,fecha::text fecha_local from ventas_revision_caja
        where punto=$1 and referencia=$2 and jornada=coalesce($3::date,($4::timestamp-interval '6 hours')::date)
        for update`, [punto,item.id_local,item.jornada || null,item.fecha || null]);
      if (revision?.venta_id) return NextResponse.json({ok:true});
      if (item.jornada && !revision?.datos) return fail('Sincroniza el dispositivo de origen para recuperar la venta',409);
      const sale = revision ? { ...(revision.datos || item), fecha:revision.fecha_local, productoId:revision.producto,
        cantidad:Number(revision.cantidad), id_local:revision.referencia } : {...item};
      if (!sale.productoId || !sale.fecha) return fail('Revisa el producto y la fecha',400);
      // El calendario selecciona la jornada comercial (empieza a las 06:00).
      if (/^\d{4}-\d{2}-\d{2}$/.test(sale.fecha)) sale.fecha += ' 06:00:00';
      await q("select set_config('caja.venta_web',$1,true)", [String(punto)]);
      const transfers = new Map<string,number>();
      if (revision?.transferencia) {
        const saved = await registrarTransferencia(q,punto,revision.transferencia);
        transfers.set(revision.transferencia.numeroTransaccion,saved.server_id);
      }
      const saved = await registrarVenta(q,punto,sale,transfers,true);
      if (revision) await q(`update ventas_revision_caja set venta_id=$4,transferencia_id=$5
        where punto=$1 and jornada=$2 and referencia=$3`,[punto,revision.jornada,revision.referencia,saved.server_id,saved.transferencia_id]);
      return NextResponse.json({ok:true});
    });
  } catch (error) {
    if (error instanceof Error && /^(Stock insuficiente|Producto no encontrado|Cantidad inválida|Revisa las cantidades|Datos de transferencia)/.test(error.message)) return fail(error.message,409);
    const referencia = crypto.randomUUID().slice(0, 8);
    const codigo = (error as {code?: string})?.code;
    console.error('Error al registrar venta web', { referencia, punto, codigo, error });
    if (codigo === '42P01' || codigo === '42703' || codigo === '42883') {
      return fail(`Falta una tabla, columna o función en la base de datos. Referencia: ${referencia}.`, 503);
    }
    if (error instanceof Error && /CAJA_CERRADA|JORNADA_ANTERIOR/.test(error.message)) {
      return fail(`La base de datos bloqueó la venta por el cierre de caja. Revisa la migración de cuadres. Referencia: ${referencia}.`, 409);
    }
    return fail(`Error del servidor al registrar la venta. Referencia: ${referencia}.`,500);
  }
}
export { handle as GET, handle as POST };

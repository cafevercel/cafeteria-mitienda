
import { NextRequest, NextResponse } from 'next/server';
import { registrarVenta, registrarTransferencia } from '@/lib/registrarVenta';
import { query, ensureDbSchema, transaction } from '@/lib/db';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { sales, vendedorId } = body;

    if (!sales || !Array.isArray(sales) || !vendedorId) {
      return NextResponse.json({ error: 'Faltan datos requeridos (sales, vendedorId)' }, { status: 400 });
    }

    // Asegurar que el esquema cuenta con la columna id_local e índices
    try {
      await ensureDbSchema();
    } catch (schemaErr) {
      console.warn('Advertencia asegurando esquema en bulk ventas:', schemaErr);
    }

    const results = [];
    const errors = [];
    const syncedTransfers = [];
    const transferMap = new Map<string, number>();

    // El móvil conserva las ventas fuera de jornada para revisión. No aplicar
    // sus transferencias, ni tocar existencias, aunque ya haya reabierto la caja.
    const entradas = [...sales, ...(Array.isArray(body.transfers) ? body.transfers : [])];
    const fechas = entradas.map(item => item.fecha || null);
    const bloqueadas = await query(
      `SELECT i-1 AS idx, (f.fecha::timestamp-interval '6 hours')::date::text dia
       FROM jsonb_array_elements_text($2::jsonb) WITH ORDINALITY AS f(fecha,i)
       LEFT JOIN cuadres_caja c ON c.punto=$1 AND c.jornada=(f.fecha::timestamp-interval '6 hours')::date
       WHERE (f.fecha::timestamp-interval '6 hours')::date < jornada_caja() OR f.fecha::timestamp >= date_trunc('second',c.cierre AT TIME ZONE 'America/Havana')`,
      [vendedorId, JSON.stringify(fechas)]
    );
    const retenidas = new Set<any>();
    const transferenciasRetenidas = new Set<string>();
    for (const row of bloqueadas.rows) {
      const item = entradas[Number(row.idx)];
      retenidas.add(item);
      const numero = item.numeroTransaccion || item.numero_transaccion;
      if (numero) transferenciasRetenidas.add(numero);
      if (Number(row.idx) >= sales.length) continue;
      const ref = item.uuid || item.id_local;
      const transferencia = Array.isArray(body.transfers) && numero
        ? body.transfers.find((t: any) => t.numeroTransaccion === numero) : null;
      const revision = await query(
        `INSERT INTO ventas_revision_caja(punto,jornada,referencia,fecha,producto,cantidad,datos,transferencia)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (punto,jornada,referencia) DO UPDATE
         SET datos=coalesce(ventas_revision_caja.datos,excluded.datos),
             transferencia=coalesce(ventas_revision_caja.transferencia,excluded.transferencia)
         RETURNING venta_id, transferencia_id`,
        [vendedorId,row.dia,ref || item.fecha+'-'+item.productoId,item.fecha,item.productoId,item.cantidad,JSON.stringify(item),transferencia ? JSON.stringify(transferencia) : null]
      );
      const aprobada = revision.rows[0];
      if (aprobada.venta_id) {
        results.push({ id_local: item.id_local || ref, server_id: aprobada.venta_id, status: 'already_exists' });
        if (transferencia && aprobada.transferencia_id) {
          syncedTransfers.push({ id_local: transferencia.id_local, server_id: aprobada.transferencia_id, status: 'already_exists' });
        }
        continue;
      }
      errors.push({id_local: item.id_local || ref, codigo:'CAJA_CERRADA', error:'Venta retenida. Regístrala desde Pendientes en la web del vendedor.'});
    }

    // Un dispositivo que ya conoce la retención solo consulta su aprobación.
    for (const item of sales) {
      if (!item.revision_caja || retenidas.has(item)) continue;
      retenidas.add(item);
      const numero = item.numeroTransaccion || item.numero_transaccion;
      if (numero) transferenciasRetenidas.add(numero);
      errors.push({ id_local: item.id_local, codigo: 'CAJA_CERRADA', error: 'No se encontró el cierre de la venta retenida.' });
    }

    // 1. Sincronizar transferencias primero para asociar su ID a las ventas
    if (body.transfers && Array.isArray(body.transfers)) {
      for (const t of body.transfers) {
        if (retenidas.has(t) || transferenciasRetenidas.has(t.numeroTransaccion)) continue;
        try {
          if (!t.clienteNombre || !t.numeroTransaccion || !t.banco) continue;
          const saved = await registrarTransferencia(query, vendedorId, t);
          transferMap.set(t.numeroTransaccion, saved.server_id);
          syncedTransfers.push(saved);
        } catch (tErr) {
          console.error('Error insertando transfer en bulk sync:', tErr);
        }
      }
    }

    // 2. Sincronizar ventas
    for (const sale of sales) {
        if (retenidas.has(sale)) continue;
        try {
          results.push(await transaction(q => registrarVenta(q, vendedorId, sale, transferMap)));
        } catch (err: any) {
          errors.push({ id_local: sale.id_local, error: err.message });
        }
    }

    return NextResponse.json({ 
      success: errors.length === 0,
      synced: results,
      synced_transfers: syncedTransfers,
      errors: errors 
    });

  } catch (error: any) {
    console.error('Error en bulk sync:', error);
    return NextResponse.json({ error: 'Error interno del servidor' }, { status: 500 });
  }
}

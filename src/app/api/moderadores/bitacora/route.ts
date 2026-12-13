import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import {
  buildPriceMap,
  buildResumenEntregaFromDetalles,
  isEntregaLog,
} from '@/lib/bitacora-entrega';

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const moderadorId = searchParams.get('moderadorId');

    if (!moderadorId) {
      return NextResponse.json({ error: 'ID de moderador requerido' }, { status: 400 });
    }

    // Consulta para obtener todos los registros del moderador ordenados cronológicamente
    const result = await query(
      `SELECT id, moderador_id, accion, detalles, fecha, resumen_entrega 
       FROM bitacora_moderadores 
       WHERE moderador_id = $1 
       ORDER BY fecha DESC`,
      [moderadorId]
    );

    const needsFallback = result.rows.some(
      (row) =>
        isEntregaLog(row.accion, row.detalles) &&
        (!row.resumen_entrega ||
          (!row.resumen_entrega.items?.length && !row.resumen_entrega.total_unidades))
    );

    let priceMap: Map<string, number> | null = null;
    if (needsFallback) {
      const productosResult = await query(
        `SELECT LOWER(TRIM(nombre)) as nombre_norm, precio_compra FROM productos`
      );
      priceMap = buildPriceMap(productosResult.rows);
    }

    const enrichedLogs = result.rows.map((row) => {
      if (isEntregaLog(row.accion, row.detalles)) {
        if (
          row.resumen_entrega &&
          (row.resumen_entrega.items?.length > 0 || row.resumen_entrega.total_unidades > 0)
        ) {
          return row;
        }

        if (row.detalles && priceMap) {
          return {
            ...row,
            resumen_entrega: buildResumenEntregaFromDetalles(row.detalles, priceMap),
          };
        }
      }
      return row;
    });

    return NextResponse.json(enrichedLogs);
  } catch (error) {
    console.error('Error al obtener bitácora de moderador:', error);
    return NextResponse.json({ error: 'Error al obtener bitácora' }, { status: 500 });
  }
}

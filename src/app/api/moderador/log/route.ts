import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import {
  buildPriceMap,
  buildResumenEntregaFromDetalles,
  isEntregaLog,
  ResumenEntrega,
} from '@/lib/bitacora-entrega';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { moderadorId, accion, detalles, resumen_entrega } = body;

    if (!moderadorId || !accion || !detalles) {
      return NextResponse.json(
        { error: 'Faltan parámetros requeridos: moderadorId, accion, detalles' },
        { status: 400 }
      );
    }

    let resumenToSave: ResumenEntrega | null = null;

    if (resumen_entrega && typeof resumen_entrega === 'object') {
      resumenToSave = resumen_entrega as ResumenEntrega;
    } else if (isEntregaLog(accion, detalles)) {
      const productosResult = await query(
        `SELECT LOWER(TRIM(nombre)) as nombre_norm, precio_compra FROM productos`
      );
      const priceMap = buildPriceMap(productosResult.rows);
      resumenToSave = buildResumenEntregaFromDetalles(detalles, priceMap);
    }

    // Insertar el log en la tabla bitacora_moderadores
    const result = await query(
      `INSERT INTO bitacora_moderadores (moderador_id, accion, detalles, fecha, resumen_entrega)
       VALUES ($1, $2, $3, NOW(), $4::jsonb)
       RETURNING *`,
      [moderadorId, accion, detalles, resumenToSave ? JSON.stringify(resumenToSave) : null]
    );

    return NextResponse.json({ success: true, log: result.rows[0] });
  } catch (error) {
    console.error('Error al registrar en bitácora:', error);
    return NextResponse.json(
      { error: 'Error al registrar en bitácora', details: error instanceof Error ? error.message : '' },
      { status: 500 }
    );
  }
}

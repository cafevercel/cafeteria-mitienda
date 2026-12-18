
import { NextRequest, NextResponse } from 'next/server';
import { query, ensureDbSchema } from '@/lib/db';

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
      `SELECT i-1 AS idx, c.jornada::text dia
       FROM jsonb_array_elements_text($2::jsonb) WITH ORDINALITY AS f(fecha,i)
       JOIN cuadres_caja c ON c.punto=$1 AND c.jornada=(f.fecha::timestamp-interval '6 hours')::date
       WHERE f.fecha::timestamp >= date_trunc('second',c.cierre AT TIME ZONE 'America/Havana')`,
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
      await query(
        `INSERT INTO ventas_revision_caja(punto,jornada,referencia,fecha,producto,cantidad)
         VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
        [vendedorId,row.dia,ref || item.fecha+'-'+item.productoId,item.fecha,item.productoId,item.cantidad]
      );
      errors.push({id_local: item.id_local || ref, codigo:'CAJA_CERRADA', error:'Venta posterior al cierre. Retenida para revisión.'});
    }

    // 1. Sincronizar transferencias primero para asociar su ID a las ventas
    if (body.transfers && Array.isArray(body.transfers)) {
      for (const t of body.transfers) {
        if (retenidas.has(t) || transferenciasRetenidas.has(t.numeroTransaccion)) continue;
        try {
          const { id_local, clienteNombre, clienteTelefono, clienteCarnet, numeroTransaccion, banco, cuentaBancoId, cuentaNombre, cuentaNumero, monto, fecha, detalles, vendedorNombre } = t;
          if (!clienteNombre || !numeroTransaccion || !banco) continue;

          const existing = await query(
            'SELECT id FROM registro_transferencias WHERE numero_transaccion = $1 AND vendedor_id = $2 LIMIT 1',
            [numeroTransaccion, vendedorId ? parseInt(vendedorId, 10) : null]
          );

          if (existing.rows.length > 0) {
            const trId = existing.rows[0].id;
            transferMap.set(numeroTransaccion, trId);
            syncedTransfers.push({ id_local, server_id: trId, status: 'already_exists' });
            continue;
          }

          const fechaFinal = fecha ? new Date(fecha) : new Date();
          const detallesJson = typeof detalles === 'string' ? detalles : JSON.stringify(detalles || []);

          const res = await query(
            `INSERT INTO registro_transferencias 
             (vendedor_id, vendedor_nombre, cliente_nombre, cliente_telefono, cliente_carnet, numero_transaccion, banco, cuenta_banco_id, cuenta_nombre, cuenta_numero, monto, fecha, detalles) 
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) 
             RETURNING id`,
            [
              vendedorId ? parseInt(vendedorId, 10) : null,
              vendedorNombre || null,
              clienteNombre,
              clienteTelefono || '',
              clienteCarnet || null,
              numeroTransaccion,
              banco,
              cuentaBancoId ? parseInt(cuentaBancoId, 10) : null,
              cuentaNombre || null,
              cuentaNumero || null,
              parseFloat(monto) || 0,
              fechaFinal,
              detallesJson
            ]
          );
          if (res.rows.length > 0) {
            const trId = res.rows[0].id;
            transferMap.set(numeroTransaccion, trId);
            syncedTransfers.push({ id_local, server_id: trId, status: 'synced' });
          }
        } catch (tErr) {
          console.error('Error insertando transfer en bulk sync:', tErr);
        }
      }
    }

    // 2. Sincronizar ventas
    for (const sale of sales) {
        if (retenidas.has(sale)) continue;
        const { 
          productoId, cantidad, fecha, parametros, id_local, uuid, metodoPago, montoEfectivo, montoTransferencia,
          clienteNombre, cliente_nombre,
          clienteCarnet, cliente_carnet,
          clienteTelefono, cliente_telefono,
          numeroTransaccion, numero_transaccion,
          banco,
          cuentaBancoId, cuenta_banco_id,
          cuentaNombre, cuenta_nombre,
          cuentaNumero, cuenta_numero,
          transferenciaId, transferencia_id
        } = sale;

        try {
          await query('BEGIN');

          const vId = parseInt(vendedorId, 10);
          const pId = Number(productoId);
          const cant = Number(cantidad);
          const fechaVenta = new Date(fecha);
          const clientUniqueId = (uuid || id_local || '').toString();

          const cNombre = clienteNombre || cliente_nombre || null;
          const cCarnet = clienteCarnet || cliente_carnet || null;
          const cTelefono = clienteTelefono || cliente_telefono || null;
          const nTransaccion = numeroTransaccion || numero_transaccion || null;
          const bco = banco || null;
          const rawCuentaId = cuentaBancoId !== undefined ? cuentaBancoId : cuenta_banco_id;
          const cBancoId = rawCuentaId ? parseInt(rawCuentaId, 10) : null;
          const cNombreCuenta = cuentaNombre || cuenta_nombre || null;
          const cNumeroCuenta = cuentaNumero || cuenta_numero || null;

          // Resolver ID del registro de transferencia si aplica
          let tId = transferenciaId || transferencia_id || null;
          if (!tId && nTransaccion) {
            if (transferMap.has(nTransaccion)) {
              tId = transferMap.get(nTransaccion);
            } else {
              const exTr = await query(
                'SELECT id FROM registro_transferencias WHERE numero_transaccion = $1 AND vendedor_id = $2 LIMIT 1',
                [nTransaccion, vId]
              );
              if (exTr.rows.length > 0) {
                tId = exTr.rows[0].id;
              }
            }
          }

          // SEGURO ANTI-DUPLICADOS (IDEMPOTENCIA):
          // 1. Verificar si ya existe por id_local / uuid
          let existingVentaId: number | null = null;
          if (clientUniqueId) {
            try {
              const existingById = await query(
                'SELECT id FROM ventas WHERE vendedor = $1 AND id_local = $2 LIMIT 1',
                [vId, clientUniqueId]
              );
              if (existingById.rows.length > 0) {
                existingVentaId = existingById.rows[0].id;
              }
            } catch (e) {
              // Si la columna id_local aún no existe o hay algún error menor en la consulta
            }
          }

          // 2. Fallback: verificar por datos de negocio (mismo vendedor, producto, cantidad y fecha)
          if (!existingVentaId && fecha) {
            try {
              const existingByData = await query(
                `SELECT id FROM ventas 
                 WHERE vendedor = $1 
                   AND producto = $2 
                   AND cantidad = $3 
                   AND ABS(EXTRACT(EPOCH FROM (fecha - $4::timestamptz))) <= 2
                 ORDER BY id DESC LIMIT 1`,
                [vId, pId, cant, fechaVenta]
              );
              if (existingByData.rows.length > 0) {
                existingVentaId = existingByData.rows[0].id;
              }
            } catch (e) {
              console.warn('Error verificando duplicados por datos de negocio:', e);
            }
          }

          // Si ya existe la venta en el servidor, no volver a insertar ni descontar stock
          if (existingVentaId) {
            await query('COMMIT');
            console.log(`🛡️ Venta duplicada omitida en bulk (Servidor ID: ${existingVentaId}, Local: ${clientUniqueId})`);
            results.push({ 
              id_local: id_local || clientUniqueId, 
              server_id: existingVentaId, 
              status: 'already_exists',
              transferencia_id: tId || null,
              cuenta_nombre: cNombreCuenta,
              cuenta_numero: cNumeroCuenta,
              banco: bco,
              cliente_nombre: cNombre,
              cliente_carnet: cCarnet,
              cliente_telefono: cTelefono,
              numero_transaccion: nTransaccion
            });
            continue;
          }

          // Verificar stock y obtener datos del producto
          const productoResult = await query(
            `SELECT p.precio, p.precio_compra, p.tiene_parametros, up.cantidad as stock_disponible 
             FROM productos p 
             JOIN usuario_productos up ON p.id = up.producto_id 
             WHERE p.id = $1 AND up.usuario_id = $2`,
            [productoId, vendedorId]
          );

          if (productoResult.rows.length === 0) {
            throw new Error('Producto no encontrado en el inventario del vendedor');
          }

          const { precio: precioUnitario, precio_compra: precioCompra, stock_disponible, tiene_parametros } = productoResult.rows[0];

          // Verificar stock
          if (tiene_parametros && parametros) {
            for (const param of parametros) {
              const stockParam = await query(
                `SELECT cantidad FROM usuario_producto_parametros 
                 WHERE producto_id = $1 AND nombre = $2 AND usuario_id = $3`,
                [productoId, param.nombre, vendedorId]
              );

              if (!stockParam.rows.length || stockParam.rows[0].cantidad < param.cantidad) {
                throw new Error(`Stock insuficiente para ${param.nombre}`);
              }
            }
          } else if (!tiene_parametros && stock_disponible < cantidad) {
            throw new Error('Stock insuficiente');
          }

          // Determinar desgloses por método de pago
          const totalVenta = precioUnitario * cantidad;
          const mPago = metodoPago || 'efectivo';
          let mEfectivo = totalVenta;
          let mTransferencia = 0;

          if (mPago === 'transferencia') {
            mEfectivo = 0;
            mTransferencia = totalVenta;
          } else if (mPago === 'mixto') {
            mEfectivo = parseFloat(montoEfectivo) || 0;
            mTransferencia = parseFloat(montoTransferencia) || 0;
          }

          // Crear venta con id_local para idempotencia futura
          let ventaResult;
          const baseParams = [
            productoId,
            cantidad,
            precioUnitario,
            precioCompra || 0,
            totalVenta,
            vendedorId,
            fechaVenta,
            mPago,
            mEfectivo,
            mTransferencia,
            cNombre,
            cCarnet,
            cTelefono,
            nTransaccion,
            bco,
            cBancoId,
            cNombreCuenta,
            cNumeroCuenta,
            tId
          ];

          try {
            ventaResult = await query(
              `INSERT INTO ventas (
                 producto, cantidad, precio_unitario, precio_compra, total, vendedor, fecha, 
                 metodo_pago, monto_efectivo, monto_transferencia,
                 cliente_nombre, cliente_carnet, cliente_telefono, numero_transaccion, banco, 
                 cuenta_banco_id, cuenta_nombre, cuenta_numero, transferencia_id, id_local
               ) 
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20) RETURNING *`,
              [...baseParams, clientUniqueId || null]
            );
          } catch (insertErr: any) {
            if (insertErr?.message && insertErr.message.includes('id_local')) {
              ventaResult = await query(
                `INSERT INTO ventas (
                   producto, cantidad, precio_unitario, precio_compra, total, vendedor, fecha, 
                   metodo_pago, monto_efectivo, monto_transferencia,
                   cliente_nombre, cliente_carnet, cliente_telefono, numero_transaccion, banco, 
                   cuenta_banco_id, cuenta_nombre, cuenta_numero, transferencia_id
                 ) 
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) RETURNING *`,
                baseParams
              );
            } else {
              throw insertErr;
            }
          }

        const newVentaId = ventaResult.rows[0].id;

        // Actualizar stock y guardar parámetros
        if (tiene_parametros && parametros) {
          for (const param of parametros) {
            await query(
              `INSERT INTO venta_parametros (venta_id, parametro, cantidad)
               VALUES ($1, $2, $3)`,
              [newVentaId, param.nombre, param.cantidad]
            );

            await query(
              `UPDATE usuario_producto_parametros 
               SET cantidad = cantidad - $1 
               WHERE producto_id = $2 AND nombre = $3 AND usuario_id = $4`,
              [param.cantidad, productoId, param.nombre, vendedorId]
            );
          }
        } else {
          await query(
            'UPDATE usuario_productos SET cantidad = cantidad - $1 WHERE producto_id = $2 AND usuario_id = $3',
            [cantidad, productoId, vendedorId]
          );
        }

        // Verificar si el stock del vendedor llegó a 0 para cerrar vigencia
        const checkStockFinalBulk = await query(
          'SELECT cantidad FROM usuario_productos WHERE producto_id = $1 AND usuario_id = $2',
          [productoId, vendedorId]
        );

        if (checkStockFinalBulk.rows.length === 0 || Number(checkStockFinalBulk.rows[0].cantidad) <= 0) {
          await query(
            `UPDATE vigencias_productos 
             SET fecha_fin = NOW(), estado = 'agotada' 
             WHERE usuario_id = $1 AND producto_id = $2 AND estado = 'activa'`,
            [vendedorId, productoId]
          );
        }

        await query('COMMIT');
        results.push({ 
          id_local, 
          server_id: newVentaId, 
          status: 'synced',
          transferencia_id: tId || null,
          cuenta_nombre: cNombreCuenta,
          cuenta_numero: cNumeroCuenta,
          banco: bco,
          cliente_nombre: cNombre,
          cliente_carnet: cCarnet,
          cliente_telefono: cTelefono,
          numero_transaccion: nTransaccion
        });
      } catch (err: any) {
        await query('ROLLBACK');
        errors.push({ id_local, error: err.message });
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

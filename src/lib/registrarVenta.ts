import type { query as dbQuery } from './db';

export async function registrarTransferencia(query: typeof dbQuery, vendedorId: number, t: any) {
  const { id_local, clienteNombre, clienteTelefono, clienteCarnet, numeroTransaccion, banco, cuentaBancoId, cuentaNombre, cuentaNumero, monto, fecha, detalles, vendedorNombre } = t;
  if (!clienteNombre || !numeroTransaccion || !banco) throw Error('Datos de transferencia incompletos');

  const existing = await query(
    'SELECT id FROM registro_transferencias WHERE numero_transaccion = $1 AND vendedor_id = $2 LIMIT 1',
    [numeroTransaccion, vendedorId ? Number(vendedorId) : null]
  );

  if (existing.rows.length > 0) {
    const trId = existing.rows[0].id;
    return { id_local, server_id: trId, status: 'already_exists' };
  }

  const fechaFinal = fecha ? new Date(fecha) : new Date();
  const detallesJson = typeof detalles === 'string' ? detalles : JSON.stringify(detalles || []);

  const res = await query(
    `INSERT INTO registro_transferencias
     (vendedor_id, vendedor_nombre, cliente_nombre, cliente_telefono, cliente_carnet, numero_transaccion, banco, cuenta_banco_id, cuenta_nombre, cuenta_numero, monto, fecha, detalles)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING id`,
    [
      vendedorId ? Number(vendedorId) : null,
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
    return { id_local, server_id: trId, status: 'synced' };
  }
  throw Error('No se pudo registrar la transferencia');
}

export async function registrarVenta(query: typeof dbQuery, vendedorId: number, sale: any, transferMap: Map<string, number>, approved = false) {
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


  const vId = Number(vendedorId);
  const pId = Number(productoId);
  const cant = Number(cantidad);
  const fechaVenta = approved ? fecha : new Date(fecha);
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

  // El cierre y las sincronizaciones de este punto comparten el mismo bloqueo.
  await query('SELECT pg_advisory_xact_lock(6060,$1::integer)', [vId]);
  let existingVentaId: number | null = null;
  if (clientUniqueId) {
    const existing = await query(
      'SELECT id FROM ventas WHERE vendedor = $1 AND id_local = $2 LIMIT 1',
      [vId, clientUniqueId]
    );
    existingVentaId = existing.rows[0]?.id;
  }
  if (!existingVentaId && fecha && !approved) {
    const existing = await query(
      `SELECT id FROM ventas
       WHERE vendedor = $1 AND producto = $2 AND cantidad = $3
         AND ABS(EXTRACT(EPOCH FROM (fecha - $4::timestamptz))) <= 2
       ORDER BY id DESC LIMIT 1`,
      [vId, pId, cant, fechaVenta]
    );
    existingVentaId = existing.rows[0]?.id;
  }

  // Si ya existe la venta en el servidor, no volver a insertar ni descontar stock
  if (existingVentaId) {

    console.log(`🛡️ Venta duplicada omitida en bulk (Servidor ID: ${existingVentaId}, Local: ${clientUniqueId})`);
    return {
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
    };
  }

  // Verificar stock y obtener datos del producto
  const productoResult = await query(
    `SELECT p.precio, p.precio_compra, p.tiene_parametros, up.cantidad as stock_disponible
     FROM productos p
     JOIN usuario_productos up ON p.id = up.producto_id
     WHERE p.id = $1 AND up.usuario_id = $2 FOR UPDATE OF up`,
    [productoId, vendedorId]
  );

  if (productoResult.rows.length === 0) {
    throw new Error('Producto no encontrado en el inventario del vendedor');
  }

  const { precio: precioUnitario, precio_compra: precioCompra, stock_disponible, tiene_parametros } = productoResult.rows[0];

  if (!(cant > 0) || !Number.isFinite(cant)) throw Error('Cantidad inválida');
  if (tiene_parametros && (!Array.isArray(parametros) || parametros.some((p: any) => !(Number(p.cantidad) > 0)) ||
      new Set(parametros.map((p: any) => p.nombre)).size !== parametros.length ||
      parametros.reduce((sum: number, p: any) => sum + Number(p.cantidad), 0) !== cant)) {
    throw Error('Revisa las cantidades por parámetro');
  }

  // Verificar stock
  if (tiene_parametros && parametros) {
    for (const param of parametros) {
      const stockParam = await query(
        `SELECT cantidad FROM usuario_producto_parametros
         WHERE producto_id = $1 AND nombre = $2 AND usuario_id = $3 FOR UPDATE`,
        [productoId, param.nombre, vendedorId]
      );

      if (!stockParam.rows.length || Number(stockParam.rows[0].cantidad) < Number(param.cantidad)) {
        throw new Error(`Stock insuficiente para ${param.nombre}. Disponibles: ${stockParam.rows[0]?.cantidad ?? 0}. Solicitadas: ${param.cantidad}.`);
      }
    }
  } else if (!tiene_parametros && Number(stock_disponible) < cant) {
    throw new Error(`Stock insuficiente. Disponibles: ${stock_disponible}. Solicitadas: ${cant}.`);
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

  const ventaResult = await query(
      `INSERT INTO ventas (
         producto, cantidad, precio_unitario, precio_compra, total, vendedor, fecha,
         metodo_pago, monto_efectivo, monto_transferencia,
         cliente_nombre, cliente_carnet, cliente_telefono, numero_transaccion, banco,
         cuenta_banco_id, cuenta_nombre, cuenta_numero, transferencia_id, id_local
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20) RETURNING *`,
      [...baseParams, clientUniqueId || null]
    );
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

  return {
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
  };
}

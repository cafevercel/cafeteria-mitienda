export interface ResumenEntregaItem {
  producto_id?: number;
  nombre: string;
  cantidad: number;
  precio_compra: number;
  subtotal: number;
}

export interface ResumenEntrega {
  total_unidades: number;
  total_monto: number;
  items: ResumenEntregaItem[];
}

export function isEntregaLog(accion?: string | null, detalles?: string | null): boolean {
  return (
    accion === 'entregar_producto' ||
    Boolean(detalles && detalles.toLowerCase().startsWith('entregó'))
  );
}

export function buildPriceMap(
  rows: Array<{ nombre_norm?: string | null; precio_compra?: unknown }>
): Map<string, number> {
  const priceMap = new Map<string, number>();
  for (const p of rows) {
    if (!p.nombre_norm || p.precio_compra == null) continue;
    const price = Number(p.precio_compra) || 0;
    const prev = priceMap.get(p.nombre_norm);
    // Prefer a positive price if duplicate product names exist
    if (prev === undefined || (prev === 0 && price > 0)) {
      priceMap.set(p.nombre_norm, price);
    }
  }
  return priceMap;
}

export function parseEntregaDetalles(detalles: string): {
  posName: string | null;
  totalUnidades: number;
  items: Array<{ nombre: string; cantidad: number }>;
} {
  const text = detalles || '';
  const posMatch = text.match(/al punto de venta\s+["']([^"']+)["']/i);
  const posName = posMatch ? posMatch[1].trim() : null;

  const multiMatch = text.match(
    /^(?:Entregó\s+)?(\d+)\s+unidades\s+totales\s*\((.+?)\)(?:\s+al\s+punto\s+de\s+venta|\s*$)/i
  );
  const singleMatch = text.match(
    /^(?:Entregó\s+)?(\d+)\s+unidades\s+de\s+["']([^"']+)["']/i
  );
  const fallbackMatch = text.match(/^(?:Entregó\s+)?(\d+)\s+unidades\s+totales/i);

  const items: Array<{ nombre: string; cantidad: number }> = [];
  let totalUnidades = 0;

  if (multiMatch) {
    totalUnidades = parseInt(multiMatch[1], 10) || 0;
    const inner = multiMatch[2];
    const itemRegex = /["']([^"']+)["']\s*:\s*(\d+)/g;
    let m: RegExpExecArray | null;
    while ((m = itemRegex.exec(inner)) !== null) {
      items.push({
        nombre: m[1].trim(),
        cantidad: parseInt(m[2], 10) || 0,
      });
    }
    if (items.length > 0) {
      totalUnidades = items.reduce((sum, it) => sum + it.cantidad, 0);
    }
  } else if (singleMatch) {
    const qty = parseInt(singleMatch[1], 10) || 0;
    totalUnidades = qty;
    items.push({
      nombre: singleMatch[2].trim(),
      cantidad: qty,
    });
  } else if (fallbackMatch) {
    totalUnidades = parseInt(fallbackMatch[1], 10) || 0;
  }

  return { posName, totalUnidades, items };
}

export function buildResumenEntregaFromDetalles(
  detalles: string,
  priceMap: Map<string, number>
): ResumenEntrega {
  const parsed = parseEntregaDetalles(detalles);
  let totalMonto = 0;
  const items: ResumenEntregaItem[] = parsed.items.map((it) => {
    const unitPrice = priceMap.get(it.nombre.toLowerCase()) || 0;
    const subtotal = unitPrice * it.cantidad;
    totalMonto += subtotal;
    return {
      nombre: it.nombre,
      cantidad: it.cantidad,
      precio_compra: unitPrice,
      subtotal,
    };
  });

  return {
    total_unidades: parsed.totalUnidades,
    total_monto: totalMonto,
    items,
  };
}

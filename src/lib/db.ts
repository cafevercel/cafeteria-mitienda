import { sql } from '@vercel/postgres';

let schemaInitialized = false;

export async function ensureDbSchema() {
  if (schemaInitialized) return;
  try {
    await sql.query(`
      ALTER TABLE ventas ADD COLUMN IF NOT EXISTS metodo_pago VARCHAR(20) DEFAULT 'efectivo';
      ALTER TABLE ventas ADD COLUMN IF NOT EXISTS monto_efectivo NUMERIC(10,2) DEFAULT 0;
      ALTER TABLE ventas ADD COLUMN IF NOT EXISTS monto_transferencia NUMERIC(10,2) DEFAULT 0;
      ALTER TABLE ventas ADD COLUMN IF NOT EXISTS cliente_nombre VARCHAR(255);
      ALTER TABLE ventas ADD COLUMN IF NOT EXISTS cliente_carnet VARCHAR(50);
      ALTER TABLE ventas ADD COLUMN IF NOT EXISTS cliente_telefono VARCHAR(50);
      ALTER TABLE ventas ADD COLUMN IF NOT EXISTS numero_transaccion VARCHAR(100);
      ALTER TABLE ventas ADD COLUMN IF NOT EXISTS banco VARCHAR(100);
      ALTER TABLE ventas ADD COLUMN IF NOT EXISTS cuenta_banco_id INTEGER;
      ALTER TABLE ventas ADD COLUMN IF NOT EXISTS cuenta_nombre VARCHAR(150);
      ALTER TABLE ventas ADD COLUMN IF NOT EXISTS cuenta_numero VARCHAR(100);
      ALTER TABLE ventas ADD COLUMN IF NOT EXISTS transferencia_id INTEGER REFERENCES registro_transferencias(id) ON DELETE SET NULL;
      ALTER TABLE ventas ADD COLUMN IF NOT EXISTS id_local VARCHAR(100);
      CREATE INDEX IF NOT EXISTS idx_ventas_numero_transaccion ON ventas(numero_transaccion);
      CREATE INDEX IF NOT EXISTS idx_ventas_transferencia_id ON ventas(transferencia_id);
      CREATE INDEX IF NOT EXISTS idx_ventas_vendedor_id_local ON ventas(vendedor, id_local);
      CREATE INDEX IF NOT EXISTS idx_ventas_dedup ON ventas(vendedor, producto, fecha);
      ALTER TABLE gastos ADD COLUMN IF NOT EXISTS tipo_gasto VARCHAR(20) DEFAULT 'fijo';
      CREATE TABLE IF NOT EXISTS salarios_mensuales (
        id SERIAL PRIMARY KEY,
        usuario_id TEXT NOT NULL,
        mes INT NOT NULL,
        anio INT NOT NULL,
        salario NUMERIC(10,2) NOT NULL,
        UNIQUE(usuario_id, mes, anio)
      );
      CREATE TABLE IF NOT EXISTS registro_transferencias (
        id SERIAL PRIMARY KEY,
        vendedor_id INTEGER,
        vendedor_nombre VARCHAR(150),
        cliente_nombre VARCHAR(255) NOT NULL,
        cliente_telefono VARCHAR(50) NOT NULL,
        cliente_carnet VARCHAR(50),
        numero_transaccion VARCHAR(100) NOT NULL,
        banco VARCHAR(100) NOT NULL,
        cuenta_banco_id INTEGER,
        cuenta_nombre VARCHAR(150),
        cuenta_numero VARCHAR(100),
        monto NUMERIC(10,2) NOT NULL,
        fecha TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL,
        detalles JSONB DEFAULT '[]'::jsonb,
        creado_en TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL
      );
      ALTER TABLE registro_transferencias ADD COLUMN IF NOT EXISTS cliente_carnet VARCHAR(50);
      ALTER TABLE registro_transferencias ADD COLUMN IF NOT EXISTS cuenta_banco_id INTEGER;
      ALTER TABLE registro_transferencias ADD COLUMN IF NOT EXISTS cuenta_nombre VARCHAR(150);
      ALTER TABLE registro_transferencias ADD COLUMN IF NOT EXISTS cuenta_numero VARCHAR(100);
      CREATE INDEX IF NOT EXISTS idx_reg_transf_fecha ON registro_transferencias(fecha DESC);
      CREATE INDEX IF NOT EXISTS idx_reg_transf_vendedor ON registro_transferencias(vendedor_id);
      CREATE INDEX IF NOT EXISTS idx_reg_transf_num_transaccion ON registro_transferencias(numero_transaccion);
      CREATE INDEX IF NOT EXISTS idx_reg_transf_carnet ON registro_transferencias(cliente_carnet);
      CREATE TABLE IF NOT EXISTS cuentas_banco (
        id SERIAL PRIMARY KEY,
        nombre VARCHAR(150) NOT NULL,
        banco VARCHAR(100) NOT NULL,
        numero_cuenta VARCHAR(100) NOT NULL,
        activa BOOLEAN DEFAULT true NOT NULL,
        creado_en TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL
      );
      ALTER TABLE bitacora_moderadores ADD COLUMN IF NOT EXISTS resumen_entrega JSONB;
    `);
    schemaInitialized = true;
    console.log('✅ Esquema de base de datos verificado y actualizado.');
  } catch (err) {
    console.error('⚠️ Warning initializing schema (silent fallback):', err);
  }
}

export async function transaction<T>(work: (q: typeof query) => Promise<T>): Promise<T> {
  const client = await sql.connect();
  try {
    await client.query('BEGIN');
    const result = await work((statement, params) => client.query(statement, params));
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function query(text: string, params?: any[]) {
  try {
    if (process.env.RUN_DB_MIGRATIONS === 'true') {
      await ensureDbSchema();
    }
    const result = await sql.query(text, params);
    return result;
  } catch (error) {
    console.error('Database query error:', error);
    throw error;
  }
}
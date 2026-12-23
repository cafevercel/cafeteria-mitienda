BEGIN;
-- El móvil envía ventas.fecha en hora local de Cuba, sin zona.
CREATE OR REPLACE FUNCTION jornada_caja() RETURNS date LANGUAGE sql VOLATILE AS $$
 SELECT ((clock_timestamp() AT TIME ZONE 'America/Havana') - interval '6 hours')::date
$$;
CREATE TABLE IF NOT EXISTS cuadres_caja (
 punto integer REFERENCES usuarios(id),
 jornada date,
 moderador integer NOT NULL REFERENCES usuarios(id),
 cierre timestamptz NOT NULL DEFAULT clock_timestamp(),
 sistema_ef numeric(16,2) NOT NULL,
 sistema_tr numeric(16,2) NOT NULL,
 efectivo numeric(16,2) NOT NULL CHECK (efectivo >= 0),
 transferencia numeric(16,2) NOT NULL CHECK (transferencia >= 0),
 nota text NOT NULL DEFAULT '',
 cambios jsonb NOT NULL DEFAULT '[]',
 PRIMARY KEY(punto,jornada)
);
CREATE TABLE IF NOT EXISTS ventas_revision_caja (
 punto integer, jornada date, referencia text, fecha timestamp NOT NULL,
 producto integer NOT NULL, cantidad numeric NOT NULL,
 PRIMARY KEY(punto,jornada,referencia),
 FOREIGN KEY(punto,jornada) REFERENCES cuadres_caja(punto,jornada)
);
ALTER TABLE ventas_revision_caja
 ADD COLUMN IF NOT EXISTS datos jsonb,
 ADD COLUMN IF NOT EXISTS transferencia jsonb,
 ADD COLUMN IF NOT EXISTS venta_id integer,
 ADD COLUMN IF NOT EXISTS transferencia_id integer,
 ADD COLUMN IF NOT EXISTS aprobado_por integer REFERENCES usuarios(id);
-- Las jornadas antiguas también se revisan cuando nunca tuvieron un cierre.
ALTER TABLE ventas_revision_caja DROP CONSTRAINT IF EXISTS ventas_revision_caja_punto_jornada_fkey;
CREATE TABLE IF NOT EXISTS inicio_caja (
 punto integer PRIMARY KEY REFERENCES usuarios(id) ON DELETE CASCADE,
 desde date NOT NULL DEFAULT jornada_caja()
);
INSERT INTO inicio_caja(punto) SELECT id FROM usuarios WHERE rol='Vendedor' ON CONFLICT DO NOTHING;
CREATE OR REPLACE FUNCTION alta_caja() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.rol='Vendedor' THEN
 INSERT INTO inicio_caja(punto) VALUES(NEW.id) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS alta_caja_punto ON usuarios;
CREATE TRIGGER alta_caja_punto AFTER INSERT OR UPDATE OF rol ON usuarios FOR EACH ROW EXECUTE FUNCTION alta_caja();

CREATE INDEX IF NOT EXISTS ventas_caja_punto_fecha ON ventas(vendedor,fecha);
CREATE OR REPLACE FUNCTION ventas_caja(p integer,d date) RETURNS TABLE(ef numeric,tr numeric) LANGUAGE sql STABLE AS $$
 SELECT round(coalesce(sum(CASE metodo_pago WHEN 'transferencia' THEN 0 WHEN 'mixto' THEN monto_efectivo ELSE total END),0)::numeric,2),
 round(coalesce(sum(CASE metodo_pago WHEN 'transferencia' THEN total WHEN 'mixto' THEN monto_transferencia ELSE 0 END),0)::numeric,2)
 FROM ventas WHERE vendedor=p AND fecha>=d+time '06:00' AND fecha<(d+1)+time '06:00'
$$;

-- Serializar la venta y el cierre para el mismo punto, incluso desde otra versión de la app.
CREATE OR REPLACE FUNCTION validar_caja_venta() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(6060,NEW.vendedor::int);
 IF current_setting('caja.venta_web',true) = NEW.vendedor::text THEN RETURN NEW; END IF;
 IF (NEW.fecha-interval '6 hours')::date < jornada_caja() THEN
   RAISE EXCEPTION 'JORNADA_ANTERIOR';
 END IF;
 IF EXISTS(SELECT 1 FROM cuadres_caja WHERE punto=NEW.vendedor AND
  jornada=(NEW.fecha-interval '6 hours')::date
    AND NEW.fecha >= date_trunc('second',cierre AT TIME ZONE 'America/Havana')) THEN
 RAISE EXCEPTION 'CAJA_CERRADA';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS verificar_caja ON ventas;
CREATE TRIGGER verificar_caja BEFORE INSERT ON ventas FOR EACH ROW EXECUTE FUNCTION validar_caja_venta();

CREATE OR REPLACE FUNCTION cerrar_caja(p integer,d date,m integer,e numeric,t numeric,n text,prev_ef numeric,prev_tr numeric)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE v record;
BEGIN
 PERFORM pg_advisory_xact_lock(6060,p);
 IF d IS DISTINCT FROM jornada_caja() OR NOT EXISTS(SELECT 1 FROM usuarios WHERE id=p AND rol='Vendedor' AND activo IS NOT FALSE) THEN RETURN false; END IF;
 SELECT * INTO v FROM ventas_caja(p,d);
 IF v.ef IS DISTINCT FROM prev_ef OR v.tr IS DISTINCT FROM prev_tr THEN RETURN false; END IF;
 INSERT INTO cuadres_caja(punto,jornada,moderador,sistema_ef,sistema_tr,efectivo,transferencia,nota)
 VALUES(p,d,m,v.ef,v.tr,e,t,n) ON CONFLICT DO NOTHING;
 RETURN FOUND;
END $$;
COMMIT;

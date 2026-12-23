// Base efímera. Ejecutar con @electric-sql/pglite disponible en NODE_PATH.
const { PGlite } = require('@electric-sql/pglite');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const jwt = require('jsonwebtoken');
const { NextRequest } = require('next/server');
const db = new PGlite();
process.env.JWT_SECRET = 'temporal-solo-pruebas';
const query = (s, p) => db.query(s, p);
function load(path) {
  const source = fs.readFileSync(path, 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const out = {};
  new Function('require', 'exports', code)(
    (name) =>
      name === '@/lib/db'
        ? { query, ensureDbSchema: async () => {}, transaction: fn => db.transaction(tx => fn((s,p) => tx.query(s,p))) }
        : name === '@/lib/registrarVenta' ? load('src/lib/registrarVenta.ts')
        : require(name),
    out,
  );
  return out;
}
const route = load('src/app/api/cuadres/route.ts');
async function call(
  role,
  method = 'GET',
  body,
  expected = 200,
  params = 'punto=1',
) {
  const payload =
    role === 'Vendedor'
      ? { usuarioId: 1 }
      : { id: role === 'Moderador' ? 2 : 3 };
  const token = jwt.sign({ ...payload, rol: role }, process.env.JWT_SECRET);
  const r = await route[method](
    new NextRequest('http://localhost/api/cuadres?' + params, {
      method,
      headers: { authorization: 'Bearer ' + token },
      body: JSON.stringify(body),
    }),
  );
  const data = await r.json();
  assert.equal(r.status, expected, JSON.stringify(data));
  return data;
}
async function run() {
  await db.exec(`create table usuarios(id serial primary key,nombre text,rol text,activo boolean default true);
 insert into usuarios(nombre,rol) values('Café','Vendedor'),('Mod','Moderador'),('Admin','Almacen');
 create table ventas(vendedor int, fecha timestamp,metodo_pago text,total numeric,monto_efectivo numeric,monto_transferencia numeric);
 create table empleados(id int,usuario_id int,activo boolean);
 insert into empleados values(5,1,true);
 create table productos(id int primary key,nombre text,precio numeric,precio_compra numeric,tiene_parametros boolean);
 insert into productos values(20,'Café',10,4,false);
 create table usuario_productos(usuario_id int,producto_id int,cantidad int);
 insert into usuario_productos values(1,20,3);
 alter table ventas add column id serial,add column id_local text,add column producto int,add column cantidad int,
 add column precio_unitario numeric,add column precio_compra numeric,add column cliente_nombre text,add column cliente_carnet text,
 add column cliente_telefono text,add column numero_transaccion text,add column banco text,add column cuenta_banco_id int,
 add column cuenta_nombre text,add column cuenta_numero text,add column transferencia_id int;
 create table inventarios_fisicos(id int,vendedor_id int,fecha timestamp,moderador_id int);`);
  const migration = fs.readFileSync('src/sql/cuadres_caja.sql', 'utf8');
  await db.exec(migration);
  await db.exec(migration);
  await db.exec(`begin; select set_config('caja.venta_web','1',true); insert into ventas values(1,jornada_caja()+time '05:59','efectivo',400,0,0),
 (1,jornada_caja()+time '06:00','mixto',100,70,30),
 (1,jornada_caja()+time '06:01','transferencia',15,0,0),
 (1,jornada_caja()+time '06:02','efectivo',5,0,0);
 insert into inventarios_fisicos values(1,1,now(),2);
 insert into usuarios(nombre,rol) values('Otra','Moderador'); commit;`);
  const s = await call('Moderador');
  assert.equal(+s.ef, 75);
  assert.equal(+s.tr, 45);
  const b = {
    punto: 1,
    jornada: s.jornada,
    ef: 75,
    tr: 45,
    efectivo: 80,
    transferencia: 45,
  };
  await call('Moderador', 'POST', { ...b, ef: 3 }, 409);
  await call('Moderador', 'POST', { ...b, jornada: '2000-01-01' }, 409);
  await call('Moderador', 'POST', { ...b, efectivo: -1 }, 400);
  await call('Vendedor', 'POST', b, 403);
  await call('Moderador', 'POST', b);
  await call('Moderador', 'POST', b, 409);
  assert.equal((await call('Vendedor')).cerrada, true);
  await call('Moderador', 'PATCH', b, 403);
  await call('Almacen', 'GET', undefined, 400, 'punto=0');
  await call('Almacen', 'PATCH', { ...b, moderador: 4, version: 0 }, 409);
  await call('Almacen', 'PATCH', {
    ...b,
    moderador: 2,
    version: 0,
    efectivo: 77,
  });
  await db.exec(
    "update cuadres_caja set cierre=(jornada+time '21:00') at time zone 'America/Havana'",
  );
  await assert.rejects(
    db.exec(
      "insert into ventas values(1,jornada_caja()+time '21:01','efectivo',5,0,0)",
    ),
    /CAJA_CERRADA/,
  );
  await db.exec(
    "insert into ventas values(1,jornada_caja()+time '20:55','efectivo',5,0,0)",
  );
  const bulk = load('src/app/api/ventas/bulk/route.ts');
  const item = {
    fecha: s.jornada + ' 22:00:00',
    productoId: 20,
    cantidad: 1,
    id_local: 'a',
    metodoPago: 'efectivo',
  };
  const res = await bulk.POST({
    json: async () => ({ vendedorId: 1, sales: [item], transfers: [item] }),
  });
  assert.equal((await res.json()).errors[0].codigo, 'CAJA_CERRADA');
  const rows = await call(
    'Almacen',
    'GET',
    undefined,
    200,
    'punto=1&inventario=1&moderador=2',
  );
  assert.equal(rows[0].revision.length, 1);
  assert.equal(rows[0].cambios.length, 1);
  assert.equal(+rows[0].ef, 80);
  assert.equal(+rows[0].sistema_ef, 75);
  const { libroCaja } = load('src/lib/cuadres.ts');
  const x = require('xlsx');
  const file = x.write(libroCaja(rows, true), {
    type: 'buffer',
    bookType: 'xlsx',
  });
  const sheet = x.read(file).Sheets.Consolidado;
  assert.equal(sheet.D2.f, 'B2+C2');
  assert.equal(sheet.D5.f, 'SUM(D2:D2)');
  assert.equal(sheet.D5.v, 122);
  assert.equal(sheet.A2.w, s.jornada.slice(2).split('-').reverse().join('/'));
  // Simular la jornada siguiente sin cambiar el reloj del equipo.
  await db.exec(`create or replace function jornada_caja() returns date language sql volatile as $$
    select max(jornada)+1 from cuadres_caja
  $$;`);
  assert.equal((await call('Vendedor')).cerrada, false);
  assert.equal((await call('Moderador')).recientes.length, 1);
  const late = await bulk.POST({
    json: async () => ({ vendedorId: 1, sales: [item] }),
  });
  assert.equal((await late.json()).errors[0].codigo, 'CAJA_CERRADA');
  await db.exec(
    'insert into cuadres_caja(punto,jornada,moderador,sistema_ef,sistema_tr,efectivo,transferencia) values(1,jornada_caja(),4,0,0,88,0)',
  );
  const other = await call(
    'Almacen',
    'GET',
    undefined,
    200,
    'punto=0&moderador=4',
  );
  assert.equal(other.length, 1);
  assert.equal(+other[0].efectivo, 88);
  await call(
    'Almacen',
    'GET',
    undefined,
    400,
    'punto=1&inventario=1&moderador=4',
  );
  const history = await call(
    'Almacen',
    'GET',
    undefined,
    200,
    'punto=0&moderador=2',
  );
  assert.equal(history.length, 1);
  assert.equal(history[0].revision[0].nombre, 'Café');
  const aprobar = { ...b, moderador: 2, accion: 'aprobar', referencia: 'a' };
  await call('Vendedor', 'POST', aprobar, 403);
  await call('Almacen', 'POST', aprobar, 403);
  const web = load('src/app/api/ventas/vendedor-web/route.ts');
  async function enviar(body, expected, audience = null, punto=1, browser=true) {
    const token = jwt.sign({rol:'Vendedor',usuarioId:1,empleadoId:5,...(audience ? {aud:audience} : {})},process.env.JWT_SECRET);
    const method = body ? 'POST' : 'GET';
    const result = await web[method](new NextRequest('http://localhost/api/ventas/vendedor-web?punto='+punto,{
      method,headers:{authorization:'Bearer '+token,...(browser ? {'sec-fetch-site':'same-origin'} : {})},body:JSON.stringify(body)}));
    const data = await result.json();
    assert.equal(result.status,expected,JSON.stringify(data));
    return data;
  }
  const retained = (await enviar(undefined,200))[0];
  await enviar(retained,401,'movil');
  await enviar(retained,403,null,1,false);
  await enviar(undefined,200,'vendedor-web');
  await enviar(retained,403,'vendedor-web',2);
  await db.exec('update ventas_revision_caja set datos=null');
  await enviar(retained,409);
  const restored = await bulk.POST({ json: async () => ({ vendedorId:1, sales:[{...item,revision_caja:true}] }) });
  assert.equal((await restored.json()).errors[0].codigo, 'CAJA_CERRADA');
  await db.exec('update usuario_productos set cantidad=0');
  await enviar(retained,409);
  await db.exec('update usuario_productos set cantidad=3');
  await enviar(retained,200);
  await enviar(retained,200);
  const replay = await bulk.POST({ json: async () => ({ vendedorId:1, sales:[item] }) });
  assert.equal((await replay.json()).synced[0].status, 'already_exists');
  assert.equal((await query('select cantidad from usuario_productos')).rows[0].cantidad, 2);
  const updated = await call('Almacen','GET',undefined,200,'punto=1&moderador=2');
  assert.equal(updated[0].revision,null);
  assert.equal(+updated[0].ef,90);
  assert.equal(+updated[0].sistema_ef,75);
  const antigua = {...item,fecha:'2020-03-01 14:00:00',id_local:'antigua'};
  const old = await bulk.POST({json:async()=>({vendedorId:1,sales:[antigua]})});
  assert.equal((await old.json()).errors[0].codigo,'CAJA_CERRADA');
  await enviar((await enviar(undefined,200))[0],200);
  await db.exec('update usuario_productos set cantidad=5');
  const directa = {...item,id_local:'web-directa',fecha:s.jornada};
  await enviar(directa,200);
  await enviar(directa,200);
  assert.equal((await query('select cantidad from usuario_productos')).rows[0].cantidad,4);
  assert.equal(libroCaja(history, true).Sheets.Consolidado.D5.v, 122);
  assert.equal(libroCaja(history, true).Sheets.Consolidado.B3, undefined);
  console.log(
    'OK · migración, permisos, cierres, ventas tardías, revisión, inventario y Excel',
  );
}
run()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.close());

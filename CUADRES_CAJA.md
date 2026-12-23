# Cuadre diario por punto de venta

La cuenta de tipo Vendedor identifica el punto. Los empleados comparten su caja. La jornada se determina en el servidor en America/Havana desde las 06:00 hasta antes de las 06:00 siguientes. Los gastos quedan fuera del cálculo.

## Puesta en marcha

1. Configurar JWT_SECRET en el servidor y en el entorno de pruebas. Usar la misma clave que firma los inicios de sesión de administrador, moderador y empleado. Si cambia, volver a iniciar sesión. La API de cuadres rechaza peticiones sin clave configurada.
2. Antes de publicar las rutas de ventas, ejecutar src/sql/cuadres_caja.sql en PostgreSQL. Requiere permisos de creación de funciones, tablas, índices y triggers. La migración inicia el seguimiento desde la jornada de instalación. Supone ventas.fecha de tipo timestamp sin zona, en hora local, tal como la envía scanner-cafeteria. Verificar esa convención en el destino. El índice sobre ventas puede bloquear escrituras mientras se crea. Programar la instalación fuera de horas de venta.
3. Publicar cafeteria-mitienda y después actualizar scanner-cafeteria. La URL del móvil está en src/config/api.ts. Al iniciar se agrega revision_caja a la cola SQLite.
4. Comprobar con dos empleados del mismo punto y un moderador. Sincronizar antes del cierre, cerrar en Caja y verificar el bloqueo de ambos empleados y la independencia de un segundo punto. Revisar el resultado en Almacén → Moderadores → seleccionar moderador → Cuadres de caja.

## Operación

El moderador declara ambos importes, incluso si son cero. Puede consultar hasta siete cierres anteriores. La caja abre automáticamente a las 06:00 aunque falte el cierre. El historial individual solo muestra cierres realizados por el moderador seleccionado. Las jornadas pendientes carecen de autor y no aparecen en ese historial. Las correcciones del administrador conservan los valores anteriores en cambios.

Un dispositivo sin red que ya conoce el cierre respeta la hora de reapertura. Si desconoce el cierre puede seguir registrando ventas. La sincronización usa la hora local del teléfono, con precisión de segundos. Mantener fecha y hora automáticas. Las operaciones del mismo segundo del cierre se clasifican para revisión por precaución.

Las ventas anteriores recibidas tarde se procesan normalmente y el detalle indica si los totales actuales cambiaron. Las posteriores aparecen en Ventas por revisar con el nombre del producto. Almacén puede aprobar cada venta desde el detalle diario del cuadre. La aprobación conserva el cierre, registra la venta en su fecha original y actualiza el inventario. Si falta stock, la venta sigue en revisión. Para retenciones anteriores a esta actualización, sincronizar primero desde el dispositivo original para completar los datos de pago y las variantes. Al sincronizar de nuevo, el dispositivo recibe el identificador de la venta aprobada.

El resumen del inventario abarca desde el día comercial posterior al inventario anterior del punto hasta la jornada del inventario consultado. El primer inventario usa el inicio del seguimiento. El Excel recoge los importes recibidos del moderador seleccionado y respeta los filtros de punto, fechas y estado.

## Prueba aislada en PowerShell

Con las dependencias del proyecto instaladas, ejecutar desde cafeteria-mitienda.

```powershell
npm.cmd install --prefix "$env:TEMP/caja-check" @electric-sql/pglite --no-audit --no-fund
$env:NODE_PATH="$env:TEMP/caja-check/node_modules"
node scripts/test-cuadres.cjs
```

La prueba usa PostgreSQL temporal en memoria y no abre conexiones con la base configurada.

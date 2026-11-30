# Ensayo de los totalizadores en Postgres (PC.11 / PC.12)

Guion para correr en tu PC, en PowerShell. Se hace **solo con bases nuevas y locales**, cuyo nombre lleva «prueba».
Nunca contra producción ni con su `.env`.

> Estado: los scripts se probaron con SQLite. **Nada de esta guía se probó todavía contra Postgres ni en Windows.** Si
> un paso falla, copiá el comando y la salida completa.

## 0. Requisitos

- Node.js 22 LTS, Git y PostgreSQL 14 o posterior, con `psql`, `createdb` y `dropdb` en el `PATH`.
- Conviene la misma versión mayor de Postgres que usa producción.

## 1. Copia de trabajo

Se trabaja sobre una copia sin `node_modules` (los del contenedor son de Linux) ni `.env`. Reemplazá la primera ruta
por la carpeta del proyecto.

```powershell
$repo = 'C:\ruta\a\TIKETERA'
robocopy $repo C:\temp\tiketera-pg /E /XD node_modules .git /XF .env /NFL /NDL /NJH /NJS /NP
cd C:\temp\tiketera-pg\backend
npm.cmd install
```

## 2. Variables de cada ventana

Pegá este bloque en **cada ventana de PowerShell nueva**. Pide las claves; no se guardan en ningún archivo.

```powershell
$clave = Read-Host 'Clave del usuario postgres'
$env:PGPASSWORD = $clave
$env:PGCLIENTENCODING = 'UTF8'
$db = "postgres://postgres:$([uri]::EscapeDataString($clave))@localhost:5432/tiketera_prueba"

$env:DATABASE_URL     = $db
$env:DB_SSL           = 'false'
$env:DB_SYNC_ALTER    = 'false'
$env:NODE_ENV         = 'development'
$env:PAYMENT_PROVIDER = 'mock'
$env:RESEND_API_KEY   = ''
$env:JWT_SECRET       = [guid]::NewGuid().ToString('N')
$env:PORT             = '5060'
$env:FRONTEND_URL     = 'http://localhost:5060'
$env:ADMIN_EMAIL      = 'admin@local.test'
$env:ADMIN_PASSWORD   = Read-Host 'Clave para el admin de prueba (8 o más caracteres)'
cd C:\temp\tiketera-pg\backend
```

Los scripts reciben la base en `--db`. Los comandos usan `node` directo porque `npm run` en PowerShell puede perder
las opciones que van después de `--`.

## 3. Base nueva y datos de demo

```powershell
createdb -h localhost -U postgres -E UTF8 -T template0 tiketera_prueba
node scripts\seedDemo.js --db $db
```

Esperado: 60 compras, 3 páginas de pagas y «sin diferencias». El script crea las tablas y el admin.

## 4. Volumen

```powershell
node scripts\volumeData.js --db $db --compras 20000
```

Anotar el tiempo de «Reconstrucción de los totalizadores». Si en producción hay más compras, repetir en otra base con
una cantidad parecida.

## 5. Arranque con carga inicial

Simula el primer despliegue: compras existentes y totalizadores vacíos.

```powershell
'DELETE FROM "SalesTotals";' | psql -h localhost -U postgres -d tiketera_prueba
node server.js
```

Esperado: `Totalizadores de ventas construidos: 2 evento(s)` y después `Servidor corriendo en puerto 5060`. Anotar
cuánto tarda (el tiempo exacto de reconstrucción ya lo dio el paso 4). Cortar con `Ctrl+C` y volver a arrancar:

```powershell
node server.js
```

En este segundo arranque **no** tiene que aparecer «Totalizadores de ventas construidos». Dejalo corriendo y, en otra
ventana (con el bloque del paso 2):

```powershell
node scripts\totalsCheck.js
```

Esperado: «Con diferencias: 0».

## 6. Paneles y búsqueda

En `http://localhost:5060/adminGt` (admin del paso 2), abrir Compradores de los dos eventos y probar:

| Buscar en «Prueba de volumen» | Esperado |
|---|---|
| `josé muñoz` y `JOSÉ MUÑOZ` | Los mismos resultados |
| `jose` | Ninguno (la búsqueda distingue acentos) |
| Un código de entrada de la lista | La compra de ese código |
| `%` o `_` | Ninguno (se buscan como texto) |

En el evento de demo, `álvarez` tiene que encontrar a los compradores «Álvarez» por nombre.

Mirar también cuánto tardan abrir el panel, la última página y la búsqueda (pestaña Red del navegador), y bajar el
CSV. Cortar el servidor con `Ctrl+C`.

## 7. Planes de consulta y configuración regional

```powershell
psql -h localhost -U postgres -d tiketera_prueba -f scripts\explainCompradores.sql > explain.txt 2>&1
```

Revisar en `explain.txt`:

- `datctype` y `minusculas`: se espera `áéíóúñ` y `coincide = t`. Con una base `C` o `POSIX`, `lower()` no convierte
  las mayúsculas acentuadas; la app convierte además `ÁÉÍÓÚÜÑÀÈÌÒÙÇ` con `replace()`, así que la búsqueda no depende
  de `lc_ctype` para esas letras. En Postgres 15 o anterior también existe `SHOW lc_ctype;` (se quitó en la 16).
  Comparar con la salida de `SELECT datctype FROM pg_database WHERE datname = current_database();` en producción (solo
  lectura).
- Índices presentes: `sales_totals_event_bucket`, `purchases_event_created_id`, `purchase_items_purchase_id` y
  `tickets_purchase_id`.
- Página 1: usa `purchases_event_created_id`. Anotar los `Execution Time` de todas las consultas. La página 500 y la
  búsqueda por código son las más pesadas. Con un evento que ocupa casi toda la tabla, Postgres puede preferir un
  `Seq Scan`: importa el tiempo.

## 8. Concurrencia

Crea un evento nuevo y lanza a la vez compras, avisos de pago repetidos y tardíos, vencimientos, anulaciones,
cortesías y escaneos. Usa su propio servidor interno (pool de 5 conexiones, como la aplicación).

```powershell
node scripts\concurrencyCheck.js --db $db --operaciones 800 --paralelo 20
node scripts\totalsCheck.js
```

Correrlo tres veces. Esperado en cada una:

- `Deadlocks según Postgres: 0` y `Deadlocks en el log: 0`.
- `Esperas agotadas de conexión: 0` y `Respuestas inesperadas: 0`.
- Verificaciones durante la carga y final sin diferencias; `RESULTADO: OK`.
- `totalsCheck.js`: «Con diferencias: 0».

Anotar la tabla de tiempos y la línea «Bloqueos» (la espera en `SalesTotals` indica cuánto pesa la fila de cabecera
del evento; es un muestreo cada 100 ms).

## 9. Ventana de deploy

Ensaya el primer despliegue: la versión anterior sigue vendiendo mientras arranca la nueva. Usa **otra base** y tres
ventanas.

### Preparación (una vez)

```powershell
$repo = 'C:\ruta\a\TIKETERA'
git -C $repo fetch
git -C $repo archive --format=zip -o C:\temp\tiketera-viejo.zip origin/prod backend frontend
Expand-Archive -Force C:\temp\tiketera-viejo.zip C:\temp\tiketera-viejo
cd C:\temp\tiketera-viejo\backend
npm.cmd install
Test-Path models\SalesTotal.js
createdb -h localhost -U postgres -E UTF8 -T template0 tiketera_deploy_prueba
```

`Test-Path` tiene que dar `False`: `origin/prod` es la versión sin totalizadores. Si da `True`, ya se desplegó; usar
en `archive` el commit anterior a la tabla.

En las tres ventanas, pegar el bloque del paso 2 (con la misma clave de admin) y después:

```powershell
$db = $db -replace 'tiketera_prueba$', 'tiketera_deploy_prueba'
$env:DATABASE_URL = $db
```

### Pasos

1. **Ventana A, versión anterior:**

   ```powershell
   cd C:\temp\tiketera-viejo\backend
   $env:PORT = '5061'; $env:RATE_LIMIT_CHECKOUT_MAX = '0'
   node server.js
   ```

2. **Ventana B, escritor** (cuando A diga «Servidor corriendo»):

   ```powershell
   node scripts\deployWriter.js --url http://localhost:5061 --db $db
   ```

   `--db` es obligatorio y tiene que ser la base de A. Antes de pedirle al servidor algo que escriba, el escritor
   valida la base (local, «prueba» en el nombre, sin cuentas de cobro ni compras de una pasarela real), inserta en
   ella un evento marcador al azar, comprueba con un `GET` que el servidor lo devuelve y lo borra. Si dice que el
   servidor «no ve el marcador», A está conectado a otra base: cortalo y revisá su `DATABASE_URL`. No saltear el
   control. Esperado: «Escribiendo en el evento ...».

3. **Ventana C, versión nueva** (con el escritor andando):

   ```powershell
   $env:PORT = '5062'
   node server.js
   ```

   Anotar la hora de «Servidor corriendo».

4. Un minuto después, cortar con `Ctrl+C` el escritor (B) y después la versión anterior (A). B no tiene que haber
   mostrado errores mientras arrancaba C.
5. Antes de los 10 minutos, en B: `node scripts\totalsCheck.js`. Esperado: **con diferencias** (es lo que escribió la
   versión anterior). No usar `--repair`.
6. A los 10 minutos, C muestra `TOTALES_DESCUADRADOS ...` y `Totalizadores revisados: 1 evento(s), 1 reparado(s)`.
7. En B: `node scripts\totalsCheck.js`. Esperado: **sin diferencias**. Cortar C.

El rechequeo corre una sola vez. Lo que la versión anterior escribiera después de esos 10 minutos lo corrige el
arranque siguiente, salvo que lo haya tapado una escritura posterior o sea un borrado (que no se detecta): en esos
casos, `totalsCheck.js --repair`.

## 10. Qué guardar para PC.12

Salidas de los pasos 3, 4, 5, 8 y 9, `explain.txt` y lo observado en el paso 6.

## 11. Limpieza

```powershell
dropdb -h localhost -U postgres tiketera_prueba
dropdb -h localhost -U postgres tiketera_deploy_prueba
Remove-Item Env:PGPASSWORD
```

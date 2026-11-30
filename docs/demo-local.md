# Probar en local con datos de demo (SQLite y pasarela simulada)

`npm run seed:demo` agrega a una base **local de prueba** un evento ficticio, «Demo: Fiesta de prueba»:

- Un organizador (`organizador.demo@local.test`).
- Lotes VIP y General 1 a la vez; General 2 y General 3 encadenados. General 1 queda agotado, General 2 a la venta y
  General 3 cerrado.
- Dos packs (General 1 x4 al 10% y VIP x2 al 15%).
- Un lote de estacionamiento (30 lugares, $15.000) y $20.000 como precio en puerta.
- 64 compras: 52 pagas (2 son cortesías; 3 páginas), 5 pendientes, 3 rechazadas o vencidas y 4 devueltas. Algunas
  incluyen estacionamiento y 4 son solo de estacionamiento.
- 27 ingresos en puerta, además de escaneos rechazados (repetido, código inexistente y entrada anulada), y 2 vehículos
  ingresados.
- Staff: `puerta.demo@local.test` (puerta), `playa.demo@local.test` (estacionamiento) y `ambos.demo@local.test`
  (las dos). Usan la misma clave que el organizador.

Carga todo por la API de la aplicación, que levanta dentro del mismo proceso: no necesita un servidor corriendo y no
cambia sus límites por IP ni ningún valor por defecto.

## Regla: en SQLite con datos, siempre `DB_SYNC_ALTER=false`

Con `alter` (el valor por defecto de la aplicación), arrancar sobre una base SQLite con datos **vacía las compras, sus
líneas y las entradas**. El script nunca usa `alter`. Al arrancar el servidor, la variable tiene que ir en `false`.

**Base creada antes del estacionamiento:** no sirve para esta versión (faltan columnas, y con `alter` SQLite borra
las compras). Usar la opción A.

## Opción A: base nueva

Desde `backend/`:

```bash
npm run seed:demo -- --db "$HOME/tiketera-demo/ticketera-demo.sqlite"
```

Al terminar muestra las claves del organizador y del admin (`admin@local.test`). Para elegirlas, definir antes
`ADMIN_PASSWORD` y `DEMO_ORGANIZER_PASSWORD` (8 caracteres o más) en la consola.

Levantar el servidor sobre esa base (el puerto tiene que estar libre):

```bash
PORT=3000 FRONTEND_URL=http://localhost:3000 \
DATABASE_URL="sqlite:$HOME/tiketera-demo/ticketera-demo.sqlite" DB_SYNC_ALTER=false \
NODE_ENV=development PAYMENT_PROVIDER=mock RESEND_API_KEY= PURCHASE_HOLD_MINUTES=10080 \
JWT_SECRET="$(node -p 'require("crypto").randomBytes(32).toString("hex")')" \
node server.js
```

El servidor lee además `backend/.env`, si existe, para las variables que no estén en el comando.

## Opción B: sumar la demo a una base de prueba que ya se usa

1. Cortar el servidor que use esa base (`Ctrl+C`).
2. Copiar el archivo como respaldo.
3. Desde `backend/`: `npm run seed:demo -- --db <ruta de la base>`.
4. Volver a levantar el servidor con `DB_SYNC_ALTER=false` y `PURCHASE_HOLD_MINUTES=10080`.

Solo agrega datos (y crea las tablas e índices que falten). El admin conserva su clave.

## Qué mirar

- `/adminGt` y `/organizadorGt` > evento de demo > Compradores.
- La demo no usa dinero ni envía emails.
- `PURCHASE_HOLD_MINUTES=10080`: sin eso, el servidor vence las 5 pendientes a los 15 minutos y pasan a rechazadas.
- Búsqueda: `hernán` y `HERNÁN` encuentran los mismos nombres, y `álvarez`, `Álvarez` y `ÁLVAREZ` encuentran a «Álvarez».
  Limitación de SQLite: una letra no ASCII fuera de `ÁÉÍÓÚÜÑÀÈÌÒÙÇ` guardada en mayúscula no se encuentra por esa letra.
  En Postgres se prueba con `docs/postgres-totalizadores.md`.
- Verificar los totalizadores:
  `DATABASE_URL="sqlite:<ruta>" DB_SYNC_ALTER=false npm run totals:check` (esperado: sin diferencias).

## Si el script se niega a correr

| Mensaje | Motivo |
|---|---|
| Falta `--db` | La base se indica siempre en el comando; no se toma `DATABASE_URL` ni `.env` |
| No corre en producción | `NODE_ENV=production` o entorno de Render |
| El nombre tiene que contener «demo», «prueba» o «test» | Protección contra una base equivocada |
| Un archivo SQLite tiene que terminar en `.sqlite` | Solo se aceptan bases SQLite de archivo con esa extensión |
| Solo se admite un Postgres local | La URL no apunta a `localhost` |
| Compras de una pasarela que no es la simulada, o cuentas de cobro cargadas | Puede ser una copia de datos reales: usar una base nueva |
| La demo ya está cargada | No se duplica. Para repetirla, usar una base nueva |

Si la carga falla a mitad, el evento queda renombrado como «(incompleta ...)» y en borrador; se puede volver a correr.

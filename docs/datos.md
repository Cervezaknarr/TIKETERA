# Modelo de datos

Los modelos de Sequelize (`backend/models/`) son la fuente de verdad. No hay migraciones versionadas: el esquema se
aplica con `sequelize.sync()` al arrancar. Este documento cubre la parte de ventas y el cambio PC.02 (diseño completo
en `PLAN.md` > «Compradores» paginado y totalizadores guardados, versión 2, P-2 y P-6).

Tablas y columnas del estacionamiento: `docs/estacionamiento.md`.

## Relaciones de ventas

```
Event 1─N Lot 1─N Pack
Event 1─N Purchase 1─N PurchaseItem   (lotId, sin FK)
                   1─N Ticket         (eventId, lotId sin FK)
Event 1─N SalesTotal                  (eventId y lotId, sin FK)
```

## `SalesTotals` (`models/SalesTotal.js`)

Totalizadores guardados, una fila por **(evento, cubeta)**. Los escribe solo `utils/salesTotals.js` (PC.03) en la
misma transacción que la operación. Los lotes y packs actuales no se guardan: se leen en vivo.

| `kind` | Una fila por | `bucket` |
|---|---|---|
| `event` | evento (cabecera) | `event` |
| `line` | lote, tipo de venta y nombre vendido | `line:<lotId>:<packSize\|0>:<descuento×100>:<lotName>` |
| `admit` | lote | `admit:<lotId>` |

| Columna | Tipo | Nulo | Usada por | Contenido |
|---|---|---|---|---|
| `id` | UUID, PK | no | todas | |
| `eventId` | UUID | no | todas | |
| `bucket` | STRING(200) | no | todas | clave canónica |
| `kind` | STRING(10) | no | todas | `event`, `line`, `admit` |
| `lotId` | UUID | sí | line, admit | |
| `lotName` | STRING(60) | sí | line | nombre guardado en la línea |
| `packSize` | INTEGER | sí | line | null = sueltas |
| `discountPercent` | DECIMAL(5,2) | sí | line | |
| `soldTickets` | INTEGER, 0 | no | line | entradas vendidas (no cortesía) |
| `soldCents` | BIGINT, 0 | no | line | importe de esas líneas |
| `pendingTickets` | INTEGER, 0 | no | line | en pago |
| `refundedTickets` | INTEGER, 0 | no | line | devueltas |
| `admittedTickets` | INTEGER, 0 | no | admit, event | ingresadas |
| `admittableTickets` | INTEGER, 0 | no | event | entradas de compras `completed` |
| `revenueCents` | BIGINT, 0 | no | event | recaudado |
| `courtesyTickets` | INTEGER, 0 | no | event | cortesías |
| `noLotTickets` | INTEGER, 0 | no | event | vendidas sin lote |
| `noLotCents` | BIGINT, 0 | no | event | importe sin lote |
| `pendingNoLotTickets` | INTEGER, 0 | no | event | en pago sin lote |
| `roundingCents` | BIGINT, 0 | no | event | total menos líneas (puede ser negativo) |
| `lastSaleAt` | DATE | sí | line | compra más reciente |
| `version` | BIGINT, 0 | no | event | +1 por escritura |
| `createdAt`, `updatedAt` | DATE | no | todas | |

Restricciones:

- Único `sales_totals_event_bucket (eventId, bucket)`: clave de los upserts y de la lectura por evento.
- `kind` se valida en el modelo (no hay `CHECK` en la base).
- Sin claves foráneas. Las filas no se borran al quedar en 0; «fila ausente» equivale a «todo 0».
- `id`, `createdAt` y `updatedAt` **no tienen default en la base**: un `INSERT` en SQL directo debe darlos.
- En Postgres, `pg` devuelve los BIGINT como texto: convertir con `Number()`.

## Índices agregados a tablas existentes (sin columnas nuevas)

| Índice | Tabla y columnas | Consulta |
|---|---|---|
| `purchases_event_created_id` | `Purchases (eventId, createdAt, id)` | lista paginada y reconstrucción por tandas |
| `purchase_items_purchase_id` | `PurchaseItems (purchaseId)` | líneas de una compra |
| `tickets_purchase_id` | `Tickets (purchaseId)` | entradas de una compra y búsqueda por código |

## Aplicar

Arrancar el servidor. `sync` crea las tablas y los índices que faltan (por nombre), con `DB_SYNC_ALTER` en `true` o
`false`: **no hace falta cambiar la variable**.

Antes de producción (solo lectura, para descartar índices equivalentes con otro nombre):

```sql
SELECT tablename, indexname, indexdef
FROM pg_indexes
WHERE schemaname = current_schema()
  AND tablename IN ('Purchases', 'PurchaseItems', 'Tickets', 'SalesTotals')
ORDER BY tablename, indexname;
```

`CREATE INDEX` sin `CONCURRENTLY` bloquea un momento las escrituras de cada tabla: desplegar fuera de un pico de
ventas. No usar `concurrently: true` (si falla queda un índice inválido que `sync` no reintenta).

## Revertir

1. Volver al código anterior. Funciona aunque la tabla y los índices sigan en la base, así que alcanza con esto.
2. Opcional, para quitar el esquema (con el código ya revertido, si no `sync` lo vuelve a crear). En producción,
   **solo con confirmación del usuario**:

```sql
DROP INDEX IF EXISTS "purchases_event_created_id";
DROP INDEX IF EXISTS "purchase_items_purchase_id";
DROP INDEX IF EXISTS "tickets_purchase_id";
DROP TABLE IF EXISTS "SalesTotals";
```

Si se revierte el código y se vuelve a desplegar sin borrar la tabla, las filas quedan viejas hasta que arranca la
versión nueva, que las reconstruye sola (ver «Puesta al día de los totalizadores»).

## Puesta al día de los totalizadores

Se reconstruyen desde las compras (`utils/salesTotals.js`):

| Cuándo | Qué eventos |
|---|---|
| Al arrancar, antes de atender | sin cabecera, o con el `updatedAt` más nuevo de sus `Purchases` y `Tickets` posterior al de la cabecera |
| Una vez, `SALES_TOTALS_RECHECK_MINUTES` después (10) | los anteriores y los que cambiaron desde 30 minutos antes del arranque |
| A mano | `npm run totals:check` (desde `backend/`) |

Para que la comparación sirva, el `updatedAt` de la cabecera nunca retrocede y toda escritura propia lo deja igual o
más nuevo que lo que escribió. Un cambio en `Purchases` o `Tickets` que no altere los totales se guarda con
`silent: true`. La consulta agrega sobre todas las compras y entradas: corre solo al arrancar y en el rechequeo.

La comparación por fechas **no detecta** borrados ni cambios a mano que no toquen `updatedAt`, y lo que otra
instancia escriba sin totalizar después del rechequeo puede quedar tapado por una escritura posterior. En esos casos:

```bash
npm run totals:check                # muestra las diferencias, no cambia nada
npm run totals:check -- --repair    # las corrige
```

**Bloqueo de escrituras: no correrlos en horario de puerta.** La reconstrucción y `totals:check`, **aun sin
`--repair`**, toman la cabecera del evento: mientras lo revisan, sus ventas, pagos, anulaciones y escaneos esperan
(más cuanto más compras tenga). Vale también para el arranque y el rechequeo: no desplegar ni reiniciar en horario de
puerta si hay eventos desactualizados.

## SQLite (desarrollo y tests)

El `alter` de Sequelize en SQLite rehace cada tabla y convierte los índices únicos compuestos en un `UNIQUE` por
columna. Por eso `SalesTotal` ignora `alter` solo en SQLite: un cambio de sus columnas exige una base nueva.
`StaffEvents` sufre el mismo problema (anterior a PC.02).

**Sobre una base SQLite con datos, usar siempre `DB_SYNC_ALTER=false`.** Con `alter` el arranque puede terminar bien
pero vaciar `Purchases`, `PurchaseItems` y `Tickets` (comprobado igual con el código anterior a PC.02).

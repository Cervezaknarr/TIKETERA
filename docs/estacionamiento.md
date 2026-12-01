# Estacionamiento: API, datos y despliegue

Decisiones y reglas: `PLAN.md` > «Estacionamiento». Interfaz: `docs/ux/estacionamiento.md`.

**Regla principal: un estacionamiento nunca genera un `Ticket`.** Emite un `ParkingPass`, así el escáner de la puerta no
lo admite.

## Datos
- `Lot.kind` y `PurchaseItem.kind`: `ticket` (por defecto) o `parking`.
- `Event.parkingDoorPrice`: precio informativo en puerta (`null` = no se muestra). No se cobra.
- `StaffEvent.access`: `door` (por defecto), `parking` o `both`.
- `ParkingPasses`: un vehículo por fila (`holderName`, `plate`, `code`, `status` `pending|valid|used|void`). Se crea en
  el checkout en `pending`; el pago la pasa a `valid`. Una compra vencida la deja en `pending`.
- `ParkingScans`: registro de escaneos del estacionamiento (`Scan` sigue siendo solo de la puerta).
- `Purchase.quantity` cuenta solo entradas (0 si la compra es solo estacionamiento).
- Totalizadores: las líneas suman en `line` y en la recaudación; el ingreso de un vehículo solo en `admit:<lotId>`.

## API
| Ruta | Quién | Cambio |
|---|---|---|
| `POST /api/purchases/checkout` | público | `parking: [{ lotId, holderName, plate }]`, uno por vehículo. Tope `MAX_PARKING_PER_PURCHASE` (10), aparte del de entradas. Un lote de estacionamiento en `items` o `packs` responde 400 |
| `GET /api/purchases/tickets/:accessToken` | token | suma `parking` (sin los `pending`), `items[].kind` y `event.parkingDoorPrice` |
| `POST /api/events`, `PUT /api/events/:id` | admin | `parkingDoorPrice`; en el alta, `lots[].kind` |
| `POST /api/events/:eventId/lots` | admin | `kind` (no se puede cambiar después) |
| `PUT /api/organizer/events/:eventId/parking-price` | admin u organizador del evento | `{ parkingDoorPrice: number \| null }` |
| `POST /api/users`, `PUT /api/users/:id` | admin | `eventAccess: { <eventId>: "door"\|"parking"\|"both" }` |
| `POST`/`PUT /api/organizer/events/:eventId/staff` | admin u organizador | igual, solo en sus eventos |
| `GET /api/checkin/my-events` | staff | cada evento trae `access: { door, parking }` |
| `POST /api/checkin/events/:id/sync`, `GET .../stats` | acceso `door` | un código de estacionamiento da `invalid` con `reason: "parking_pass"` y no se consume |
| `POST /api/checkin/events/:id/parking/sync` | acceso `parking` | mismo cuerpo que `sync` (hasta 50 escaneos); responde `results[].pass`; una entrada da `reason: "ticket"` |
| `GET /api/checkin/events/:id/parking/stats` | acceso `parking` | `total`, `admitted`, `pending`, `void`, `rejectedScans` |
| `POST /api/checkin/events/:id/parking/search` | acceso `parking` | `{ q }` (3 a 100 caracteres): hasta 20 pases pagos por nombre o patente |
| `PUT /api/purchases/event/:eventId/parking/:passId` | admin u organizador del evento | `{ holderName?, plate? }` de un pase no usado ni anulado |
| `/list`, `/stats`, `/export` de Compradores | admin u organizador | `parkingPasses` en cada compra; búsqueda por patente y titular; `lots[].kind`; el CSV suma `Tipo`, `Titular`, `Patente` |

El dispositivo de estacionamiento no descarga la lista de vehículos: funciona solo con señal.

## Precio en puerta
Se configura en `/adminGt`, dentro de cada tanda de estacionamiento (y al crearla); el organizador lo cambia en «Mis
eventos». Es un solo valor por evento (`Event.parkingDoorPrice`). Se muestra dentro de la tanda en la compra, en el
resumen, en «mis entradas» y destacado en el email. Vacío = no se muestra.
Lo guardan tanto «Guardar lote» de la tanda como «Guardar datos del evento».

## Comprobante y email
- El estacionamiento se envía en **un email aparte** del de las entradas (una compra mixta recibe dos; «Enviar mail»
  manda los dos).
- Comprobante naranja con «P», QR marrón oscuro (`PASS_QR_COLOR`), patente destacada y aclaraciones.
- Las aclaraciones salen de `parkingNotes` (`utils/parking.js`); «mis entradas» las recibe en `parkingNotes`.

## Desplegar
1. Copia de la base, sin ventas ni puerta en curso.
2. `DB_SYNC_ALTER=true` para este deploy (cuatro columnas en tablas existentes; las tablas nuevas se crean solas).
3. Verificar el arranque y volver a `DB_SYNC_ALTER=false`.
4. `MAX_PARKING_PER_PURCHASE` es opcional. El sitio público muestra 10 fijo: si se cambia el tope, cambiar también
   `MAX_PARKING` en `frontend/index.html`.

En local, una base SQLite creada antes de este cambio **no sirve** con `DB_SYNC_ALTER=false` (faltan columnas) y con
`alter` borra las compras: usar una base nueva (`npm run seed:demo`).

## Revertir
**Antes de volver atrás, `DB_SYNC_ALTER=false`.** Con `true`, la versión anterior arranca y **borra** `Lots.kind`,
`PurchaseItems.kind` y `StaffEvents.access` (comprobado en el ensayo del 2026-11-30). Al volver a actualizar, los lotes
de estacionamiento quedarían como entradas.

El código anterior no conoce `kind`: **vendería los lotes de estacionamiento como entradas** y, al confirmarse un pago
pendiente, emitiría entradas que dejan pasar a una persona. Antes de volver atrás: agotar esos lotes, esperar a que no
queden compras pendientes que los incluyan y anotar los pases vendidos (el código anterior no los valida).

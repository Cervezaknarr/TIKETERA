# API: compradores de un evento

Contrato para el frontend. Cubre las rutas de «Compradores» (`/api/purchases/event/:eventId...`); el resto de la API
no está documentado acá. Código: `backend/controllers/purchaseController.js` y `backend/routes/purchaseRoutes.js`.

Estacionamiento (campos y rutas nuevas, también en estas lecturas): `docs/estacionamiento.md`.

## Permisos y errores comunes

Todas piden `Authorization: Bearer <token>` y dejan pasar al **admin** o al **organizador de ese evento**. Las de
lectura (`GET /event/:eventId`, `/stats`, `/list` y `/export`) responden `Cache-Control: no-store`, también en los
errores; `/resend` y `/void` no mandan esa cabecera.

| Estado | Cuándo |
|---|---|
| 401 | Sin token, token inválido o vencido |
| 403 | Staff, organizador de otro evento o de un evento sin organizador |
| 404 | El evento no existe |
| 400 | Datos inválidos (ver cada ruta) |
| 500 | Error interno |

Cuerpo de error: `{ "success": false, "message": "texto en español para mostrar" }`.

## Cambio respecto de la versión anterior

- `GET /api/purchases/event/:eventId` **ya no trae `stats`** y devuelve **solo la primera página (20 compras)**.
- Las estadísticas se piden en `/stats`, la lista en `POST /list` y el CSV en `/export`. El navegador ya no debe
  filtrar, buscar ni armar el CSV con la lista.

## `GET /api/purchases/event/:eventId/stats`

Totalizadores guardados, tal cual: el servidor no suma ni agrupa. Las cuentas de presentación las hace el frontend
(`PLAN.md` P-7) para armar el objeto `stats` de E-4.

```jsonc
{
  "success": true,
  "generatedAt": "2026-11-25T18:00:00.000Z",
  "rows": [
    {
      "kind": "line",              // "event" | "line" | "admit"
      "lotId": "uuid",             // null en "event"
      "lotName": "General",        // solo "line" (puede ser null en compras viejas)
      "packSize": 4,               // solo "line"; null = entradas sueltas
      "discountPercent": 10,       // número; null = entradas sueltas
      "soldTickets": 8, "soldCents": 360000, "pendingTickets": 0, "refundedTickets": 0,
      "admittedTickets": 0, "admittableTickets": 0, "revenueCents": 0, "courtesyTickets": 0,
      "noLotTickets": 0, "noLotCents": 0, "pendingNoLotTickets": 0, "roundingCents": 0,
      "lastSaleAt": "2026-11-25T17:59:00.000Z"   // solo "line"
    }
  ],
  "lots":  [{ "id": "uuid", "name": "General", "position": 0, "quantity": 100,
              "ticketsAvailable": 92, "locked": false }],   // en el orden del evento
  "packs": [{ "lotId": "uuid", "quantity": 4, "discountPercent": 10 }]
}
```

- `rows: null` (con 200) = no se pudieron leer los totalizadores: mostrar el aviso. `lots` y `packs` llegan igual.
- `rows: []` = el evento todavía no tuvo compras (no hay cabecera).
- Todos los contadores vienen en todas las filas, como enteros. Los importes están en **centavos**;
  `roundingCents` puede ser negativo.
- Puede haber filas con todos los contadores en 0 (una compra rechazada o anulada): ignorarlas.
- Puede haber varias filas `line` con el mismo lote y tipo de venta y distinto `lotName` (el lote se renombró).

| `kind` | Cuántas | Contadores que usa |
|---|---|---|
| `event` (cabecera) | 1 por evento | `admittedTickets`, `admittableTickets`, `revenueCents`, `courtesyTickets`, `noLotTickets`, `noLotCents`, `pendingNoLotTickets`, `roundingCents` |
| `line` | lote × tipo de venta × nombre vendido | `soldTickets`, `soldCents`, `pendingTickets`, `refundedTickets` |
| `admit` | 1 por lote con ingresos | `admittedTickets` |

Cómo armar E-4 (referencia: `PLAN.md` P-7):

| Campo de E-4 | Sale de |
|---|---|
| `totals.sold` | Σ `line.soldTickets` + cabecera `noLotTickets` |
| `totals.revenue` | cabecera `revenueCents` / 100 |
| `totals.courtesies`, `admitted`, `admittable` | cabecera `courtesyTickets`, `admittedTickets`, `admittableTickets` |
| `totals.available` | Σ `lots.ticketsAvailable` |
| `totals.pending` | Σ `line.pendingTickets` + cabecera `pendingNoLotTickets` |
| por lote: `sold`, `revenue`, `pending`, `refunded` | Σ de sus filas `line` |
| por lote: `admitted` | fila `admit` de ese lote (no sumar la cabecera: incluye cortesías) |
| `breakdown` | filas `line` por (`packSize`, `discountPercent`); `packs = tickets / packSize`; `offered` si está en `packs` |
| `status` | `ticketsAvailable <= 0` → `sold_out`; si no, `locked` → `locked`; si no, `on_sale` |
| lote borrado | filas `line` con `lotId` fuera de `lots` y algún contador distinto de 0; nombre = el de `lastSaleAt` más reciente |
| `noLot` | cabecera `noLotTickets` / `noLotCents` (null si ambos son 0) |
| `roundingAdjustment` | cabecera `roundingCents` / 100 |

El organizador recibe las mismas filas que el admin, `courtesyTickets` incluido: ocultar «Cortesías» es tarea de su
pantalla (como hasta ahora).

## `POST /api/purchases/event/:eventId/list`

Una página de compras. Cuerpo JSON (todo opcional):

| Campo | Tipo | Por defecto | Regla |
|---|---|---|---|
| `page` | entero | 1 | 1 a 10000 |
| `pageSize` | entero | 20 | 1 o más; mayor a 20 se usa como 20 |
| `status` | texto | `"all"` | `all`, `completed`, `pending`, `failed`, `refunded` |
| `q` | texto | `""` | hasta 100 caracteres (contados antes de recortar); vacío = sin búsqueda; con carácter nulo, 400 |

Los tipos son estrictos: `"page": "2"` o `null` en cualquier campo dan 400. Campos desconocidos se ignoran. Un JSON mal
formado o un cuerpo que no es un objeto (un valor suelto) responde 500 y **no** lleva `Cache-Control: no-store`: es la
excepción a lo dicho arriba.

Búsqueda: subcadena literal en nombre, email, `lotName` de la compra y código de sus entradas. No distingue
mayúsculas y **sí acentos** («angel» no encuentra «Ángel»). Además de A-Z, en los dos motores se igualan
`Á É Í Ó Ú Ü Ñ À È Ì Ò Ù Ç` con sus minúsculas; en SQLite local, otra letra no ASCII solo se encuentra si está guardada
en minúscula (en cualquier caja de la búsqueda). El texto buscado se normaliza a NFC.

```jsonc
{
  "success": true,
  "purchases": [ /* misma forma que antes: la compra con "Tickets" (por código) e "items" */ ],
  "page": 1,          // la pedida
  "pageSize": 20,     // la usada
  "total": 137,       // compras que cumplen filtro y búsqueda
  "totalPages": 7     // 0 si total es 0
}
```

Orden: `createdAt` descendente y, a igualdad, `id` descendente. Una página pasada del final devuelve
`purchases: []` con `total` y `totalPages` reales.

## `GET /api/purchases/event/:eventId`

Compatibilidad: igual que `POST /list` sin cuerpo (página 1, `all`, 20). **Ignora la query.**

## `POST /api/purchases/event/:eventId/export` (filtrada, la que usan los paneles)

Body `{ status?, q?, type? }`, con las mismas reglas que `/list`. Exporta **todas las páginas** de lo que muestra la
lista. Va por POST para que el texto buscado no quede en la URL.

- Mismo formato y columnas que la exportación completa.
- `type: "tickets"` deja solo filas de entradas y `"parking"` solo de estacionamiento; sin `type`, las dos.
- Incluye lo que todavía no se emitió: vehículos sin pagar (`Sin pagar`, sin código) y una fila `Sin emitir` por cada
  compra con entradas que aún no tiene ninguna.
- Nombre: `compradores-<título>[-pagadas|-pendientes|-rechazadas|-devueltas][-entradas|-estacionamiento][-busqueda].csv`.
- Auditoría `PURCHASES_EXPORT`: filas, estado, tipo y si hubo búsqueda; nunca el texto buscado.

`/list` acepta `type`: `all` (por defecto), `tickets` o `parking`.

## `GET /api/purchases/event/:eventId/export`

CSV de **todas** las compras del evento (no admite filtro ni búsqueda; ignora la query). Bajarlo con `fetch` y la
cabecera `Authorization`, y guardarlo desde un `Blob`.

- `Content-Type: text/csv; charset=utf-8`; `Content-Disposition: attachment; filename="compradores-<título>.csv"`
  (solo letras ASCII, números, `_` y `-` en el título, hasta 80 caracteres).
- BOM, separador `;`, fin de línea CRLF, todas las celdas entre comillas, sin salto final.
- Columnas: `Codigo`, `Lote`, `Estado entrada` (`Válida`, `Ingresó`, `Anulada`), `Ingreso`, `Comprador`, `Email`,
  `Estado compra` (`Pagada`, `Pendiente`, `Rechazada`, `Reembolsada`), `Fecha compra`.
- Una fila por entrada (compras sin entradas no aparecen; las cortesías sí), compras de la más nueva a la más vieja
  y entradas por código. Un evento sin entradas devuelve solo la cabecera.
- Fechas en hora de Argentina, 24 horas (`1/1/2026, 22:05:09`).
- Una celda que empieza con `= + - @`, tabulación o retorno de carro lleva `'` delante.
- Se genera en streaming: si falla a mitad, **se corta la conexión** y el `fetch` falla (al leer el cuerpo). Un
  fallo antes de empezar responde 500 con JSON.
- Queda auditado como `PURCHASES_EXPORT` (cantidad de filas, sin datos personales).

## Cobros de la pasarela: comisión, impuestos y neto

Solo informa: no cambia compras ni totalizadores. El detalle se guarda en `PaymentFee` (una fila por compra) al llegar
el webhook de un pago aprobado, o al pedirlo con `sync`. Mismos permisos que el resto (admin u organizador del
evento, `no-store`).

| Ruta | Respuesta |
|---|---|
| `GET /api/purchases/event/:eventId/payment-fees` | `{ paidPurchases, withDetail, missing, gross, gatewayFee, financingFee, taxes, net, withoutNet, taxBreakdown: [{ label, amount }], byMethod: [{ type, payments, gross, deducted }], byAccount: [{ accountId, kind, name, tokenHint, active, payments, gross, deducted, gatewayFee, financingFee, taxes: [{ label, amount }], net, withoutNet }], deductedPercent }` |
| `POST /api/purchases/event/:eventId/payment-fees/sync` | Cuerpo opcional `{ skip }`. `{ updated, notFound, failed, remaining }`: busca en la pasarela (de a 25) las compras pagas sin detalle, salteando las primeras `skip` (las ya consultadas sin resultado) |

- `byAccount`: por la cuenta de Mercado Pago que cobró cada compra (`Purchase.paymentAccountId`), la activa primero.
  `kind`: `account` (cargada en la web; `active` si es la activa del evento), `general` (sin cuenta: token de las
  variables de entorno) o `deleted` (la cuenta ya no existe). Nunca incluye el token, solo `tokenHint`. El panel muestra
  el cuadro si hay más de una. El `sync` también consulta cada compra con su propia cuenta, aunque esté desactivada.
- `byMethod.type`: `account_money`, `credit_card`, `debit_card`, `prepaid_card`, `ticket`, `bank_transfer`, `atm`,
  `digital_currency`, `digital_wallet` u `other`.
- Para ver qué informa Mercado Pago de un pago puntual: `node scripts/mpPaymentPeek.js <número de operación>` con
  `MP_ACCESS_TOKEN` en la consola (solo lee; no muestra datos del comprador).

- Suma solo compras `completed` (sin cortesías ni total 0): una devuelta deja de contar.
- `gatewayFee` es la comisión como la informa Mercado Pago (`fee_details`, con su IVA). Los impuestos con nombre
  salen de `charges_details`; lo que no cierra con `net_received_amount` queda como «Otros descuentos».
- La lista (`POST .../list`) trae en cada compra `fee` (`grossAmount`, `gatewayFee`, `financingFee`, `taxes`,
  `netAmount`, `details`, `paymentMethod`, `installments`) o `null`.

## Acciones sobre una compra (sin cambios)

| Ruta | Cuerpo | Respuesta |
|---|---|---|
| `POST /api/purchases/event/:eventId/:purchaseId/resend` | — | `{ success, message }`; 400 no paga, 404, 429, 502, 503 |
| `POST /api/purchases/event/:eventId/:purchaseId/void` | `{ reason }` (3 a 200) | `{ success, message }`; 400, 404 |

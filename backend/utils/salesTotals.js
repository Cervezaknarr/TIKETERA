/**
 * Totalizadores de ventas guardados (tabla SalesTotals; PLAN.md > P-3 y P-6). Único módulo que
 * los escribe y única fuente de las reglas: qué cuenta como vendida, en pago, devuelta,
 * cortesía, sin lote, ajuste e ingreso.
 *
 * Reglas para quien lo llama:
 * - Siempre dentro de la transacción de la operación, con la compra bloqueada y su estado
 *   revalidado (de ahí sale la idempotencia: sin transición no hay escritura).
 * - Es lo último que toca la transacción antes del commit. Orden global de bloqueos:
 *   Purchase -> Lot -> Ticket -> ParkingPass -> SalesTotals (cabecera `event` y después las
 *   cubetas por clave).
 * - El estacionamiento suma en las cubetas `line` y en la recaudación; su ingreso va solo a la
 *   cubeta `admit:<lotId>`, nunca a los ingresos de personas de la cabecera.
 * - El `updatedAt` de la cabecera queda igual o más nuevo que el de las compras y entradas del
 *   evento: así el arranque detecta lo escrito sin totalizar. Un cambio en Purchases o Tickets
 *   que no pase por acá (no cambia ningún número) se guarda con `silent: true`.
 */
const crypto = require("crypto");
const { Op, QueryTypes } = require("sequelize");
const { sequelize } = require("../config/database");
const SalesTotal = require("../models/SalesTotal");
const Purchase = require("../models/Purchase");
const PurchaseItem = require("../models/PurchaseItem");
const Ticket = require("../models/Ticket");
const ParkingPass = require("../models/ParkingPass");
const { audit } = require("./audit");

const HEADER = "event";
const BATCH_SIZE = 200;
const RECHECK_DEFAULT_MINUTES = 10;
// El rechequeo mira lo que cambió desde un rato antes del arranque (instancia vieja del deploy)
const RECHECK_LOOKBACK_MS = 30 * 60 * 1000;

const COUNTERS = [
  "soldTickets",
  "soldCents",
  "pendingTickets",
  "refundedTickets",
  "admittedTickets",
  "admittableTickets",
  "revenueCents",
  "courtesyTickets",
  "noLotTickets",
  "noLotCents",
  "pendingNoLotTickets",
  "roundingCents",
];

const toCents = (value) => Math.round(Number(value || 0) * 100);

// ---------------------------------------------------------------------------------------
// Reglas (funciones puras)
// ---------------------------------------------------------------------------------------

const newEntry = (kind, data = {}) => ({
  kind,
  lotId: null,
  lotName: null,
  packSize: null,
  discountPercent: null,
  lastSaleAt: null,
  ...Object.fromEntries(COUNTERS.map((c) => [c, 0])),
  ...data,
});

const entryIn = (map, bucket, kind, data) => {
  if (!map.has(bucket)) map.set(bucket, newEntry(kind, data));
  return map.get(bucket);
};

const latest = (a, b) => {
  if (!a) return b || null;
  if (!b) return a;
  return new Date(a).getTime() >= new Date(b).getTime() ? a : b;
};

/** Líneas de una compra: sus `items` o, si no tiene, la compra misma cuando guarda un lote */
const linesOf = (purchase, items) => {
  if (items && items.length) return items;
  if (!purchase.lotId) return [];
  const { lotId, lotName, unitPrice, quantity } = purchase;
  return [{ lotId, lotName, unitPrice, quantity }];
};

/** Cubeta de una línea: lote, tipo de venta (suelta o pack tamaño + %) y nombre vendido */
const lineBucket = (line) => {
  const packSize = line.packSize == null ? null : Number(line.packSize);
  const discount = packSize === null ? 0 : Math.round(Number(line.discountPercent || 0) * 100);
  const lotName = line.lotName || "";
  return {
    bucket: `line:${line.lotId}:${packSize || 0}:${discount}:${lotName}`,
    data: {
      lotId: line.lotId,
      lotName: lotName || null,
      packSize,
      discountPercent: packSize === null ? null : discount / 100,
    },
  };
};

/**
 * Lo que una compra aporta a los totalizadores si estuviera en `status` (PLAN.md > E-3).
 * @param {object} data
 * @param {object} data.purchase compra: courtesy, lotId, lotName, unitPrice, quantity, totalPrice, createdAt
 * @param {Array} [data.lines] sus PurchaseItem (vacío en compras viejas y cortesías)
 * @param {Array<{lotId: ?string, total: number, used: number}>} [data.ticketCounts] entradas
 *   de la compra agrupadas por `Ticket.lotId` (solo cuentan en `completed`)
 * @param {Array<{lotId: string, used: number}>} [data.parkingCounts] estacionamientos de la
 *   compra que ingresaron, por lote (solo cuentan en `completed`)
 * @param {?string} status
 * @returns {Map<string, object>} cubeta -> descripción y contadores. Vacío si no aporta nada
 */
const contributionOf = ({ purchase, lines, ticketCounts = [], parkingCounts = [] }, status) => {
  const result = new Map();
  if (status !== "completed" && status !== "pending" && status !== "refunded") return result;
  const header = () => entryIn(result, HEADER, HEADER);

  if (status === "completed") {
    for (const { lotId, total, used } of ticketCounts) {
      if (!total && !used) continue;
      header().admittableTickets += total;
      header().admittedTickets += used;
      const lot = lotId || purchase.lotId;
      if (used && lot && !purchase.courtesy) {
        entryIn(result, `admit:${lot}`, "admit", { lotId: lot }).admittedTickets += used;
      }
    }
    for (const { lotId, used } of parkingCounts) {
      if (!used || purchase.courtesy) continue;
      header(); // la cabecera también se escribe: es el bloqueo y la fecha del evento
      entryIn(result, `admit:${lotId}`, "admit", { lotId }).admittedTickets += used;
    }
  }

  // Cortesías: sin lote ni plata. Anuladas (refunded) no aportan nada
  if (purchase.courtesy) {
    if (status === "completed") header().courtesyTickets += Number(purchase.quantity);
    return result;
  }

  const own = linesOf(purchase, lines);
  let linesCents = 0;
  let withoutLot = own.length === 0;

  for (const line of own) {
    if (!line.lotId) {
      withoutLot = true;
      continue;
    }
    const { bucket, data } = lineBucket(line);
    const entry = entryIn(result, bucket, "line", { ...data, lastSaleAt: purchase.createdAt || null });
    const quantity = Number(line.quantity);
    if (status === "pending") entry.pendingTickets += quantity;
    else if (status === "refunded") entry.refundedTickets += quantity;
    else {
      const cents = toCents(line.unitPrice) * quantity;
      entry.soldTickets += quantity;
      entry.soldCents += cents;
      linesCents += cents;
    }
  }

  if (status === "pending" && withoutLot) header().pendingNoLotTickets += Number(purchase.quantity);

  if (status === "completed") {
    const totalCents = toCents(purchase.totalPrice);
    header().revenueCents += totalCents;
    if (withoutLot) {
      // Compra muy vieja, sin líneas ni lote: entra entera, por su total
      header().noLotTickets += Number(purchase.quantity);
      header().noLotCents += totalCents;
    } else {
      header().roundingCents += totalCents - linesCents;
    }
  }
  return result;
};

/** contribution(to) - contribution(from) */
const transitionDeltas = (data, from, to) => {
  const deltas = new Map();
  for (const [status, sign] of [[to, 1], [from, -1]]) {
    for (const [bucket, entry] of contributionOf(data, status)) {
      const target = entryIn(deltas, bucket, entry.kind, {
        lotId: entry.lotId,
        lotName: entry.lotName,
        packSize: entry.packSize,
        discountPercent: entry.discountPercent,
      });
      target.lastSaleAt = latest(target.lastSaleAt, entry.lastSaleAt);
      for (const c of COUNTERS) target[c] += sign * entry[c];
    }
  }
  return deltas;
};

// Entradas agrupadas por su lote, como las espera contributionOf
const countTickets = (tickets) => {
  const byLot = new Map();
  for (const ticket of tickets) {
    const key = ticket.lotId || null;
    if (!byLot.has(key)) byLot.set(key, { lotId: key, total: 0, used: 0 });
    const count = byLot.get(key);
    count.total += 1;
    if (ticket.status === "used") count.used += 1;
  }
  return [...byLot.values()];
};

// Estacionamientos que ingresaron, por lote
const countParking = (passes) => {
  const byLot = new Map();
  for (const pass of passes) {
    if (pass.status !== "used") continue;
    if (!byLot.has(pass.lotId)) byLot.set(pass.lotId, { lotId: pass.lotId, used: 0 });
    byLot.get(pass.lotId).used += 1;
  }
  return [...byLot.values()];
};

// ---------------------------------------------------------------------------------------
// Escritura
// ---------------------------------------------------------------------------------------

const COLUMNS = [
  "id",
  "eventId",
  "bucket",
  "kind",
  "lotId",
  "lotName",
  "packSize",
  "discountPercent",
  ...COUNTERS,
  "lastSaleAt",
  "version",
  "createdAt",
  "updatedAt",
];

const accumulate = (column) => `"${column}" = "SalesTotals"."${column}" + excluded."${column}"`;
const replace = (column) => `"${column}" = excluded."${column}"`;

// La fecha mayor entre la guardada y la nueva (tolera nulos): nunca retrocede
const newest = (column, dialect) => {
  const greatest = dialect === "postgres" ? "GREATEST" : "MAX";
  return (
    `"${column}" = ${greatest}(COALESCE("SalesTotals"."${column}", excluded."${column}"), ` +
    `COALESCE(excluded."${column}", "SalesTotals"."${column}"))`
  );
};

// Qué hace el upsert cuando la fila ya existe
const ON_CONFLICT = {
  // Incremento atómico (nunca leer, sumar y guardar en JS)
  add: (dialect) => [
    ...COUNTERS.map(accumulate),
    accumulate("version"),
    newest("lastSaleAt", dialect),
    newest("updatedAt", dialect),
  ],
  // Reparación: pisa los contadores con los recalculados
  set: (dialect) => [
    ...COUNTERS.map(replace),
    replace("lastSaleAt"),
    accumulate("version"),
    newest("updatedAt", dialect),
  ],
  // No cambia nada: solo toma el bloqueo de la fila
  lock: () => [`"version" = "SalesTotals"."version"`],
};

// SQLite guarda las fechas como texto con este formato (el de Sequelize): hay que respetarlo
const dateValue = (value, dialect) => {
  if (!value) return null;
  const date = new Date(value);
  return dialect === "sqlite" ? date.toISOString().replace("T", " ").replace("Z", " +00:00") : date;
};

const upsert = async (eventId, bucket, entry, { mode, version = 0, at = new Date(), transaction }) => {
  const dialect = sequelize.getDialect();
  const now = dateValue(at, dialect);
  const values = {
    ...entry,
    // La base no tiene defaults para id ni fechas
    id: crypto.randomUUID(),
    eventId,
    bucket,
    lastSaleAt: dateValue(entry.lastSaleAt, dialect),
    version,
    createdAt: now,
    updatedAt: now,
  };
  const sql =
    `INSERT INTO "SalesTotals" (${COLUMNS.map((c) => `"${c}"`).join(", ")}) ` +
    `VALUES (${COLUMNS.map((_, i) => `$${i + 1}`).join(", ")}) ` +
    `ON CONFLICT ("eventId", "bucket") DO UPDATE SET ${ON_CONFLICT[mode](dialect).join(", ")}`;
  await sequelize.query(sql, { bind: COLUMNS.map((c) => values[c]), transaction });
};

const byBucket = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Suma los deltas de un evento. La cabecera va SIEMPRE primero (aunque su delta sea 0): es
 * el bloqueo que ordena a todos los escritores del evento. El resto, por clave
 */
const applyDeltas = async (eventId, deltas, transaction) => {
  await upsert(eventId, HEADER, deltas.get(HEADER) || newEntry(HEADER), {
    mode: "add",
    version: 1,
    transaction,
  });
  for (const bucket of [...deltas.keys()].filter((key) => key !== HEADER).sort(byBucket)) {
    const entry = deltas.get(bucket);
    if (COUNTERS.every((c) => entry[c] === 0)) continue;
    await upsert(eventId, bucket, entry, { mode: "add", transaction });
  }
};

/**
 * Registrar el cambio de estado de una compra (`from` = null al crearla). La compra ya tiene
 * que estar guardada con sus líneas y entradas, y bloqueada por la transacción
 */
const recordPurchaseTransition = async (purchase, from, to, transaction) => {
  if (!transaction) throw new Error("recordPurchaseTransition requiere una transacción");
  const lines = await PurchaseItem.findAll({ where: { purchaseId: purchase.id }, transaction });
  const tickets =
    from === "completed" || to === "completed"
      ? await Ticket.findAll({
          where: { purchaseId: purchase.id },
          attributes: ["lotId", "status"],
          transaction,
        })
      : [];
  const passes =
    from === "completed" || to === "completed"
      ? await ParkingPass.findAll({
          where: { purchaseId: purchase.id },
          attributes: ["lotId", "status"],
          transaction,
        })
      : [];
  const data = {
    purchase,
    lines,
    ticketCounts: countTickets(tickets),
    parkingCounts: countParking(passes),
  };
  await applyDeltas(purchase.eventId, transitionDeltas(data, from, to), transaction);
};

/**
 * Registrar un ingreso en puerta. Llamar solo si el update condicional de la entrada
 * ("valid" -> "used") afectó una fila
 */
const recordTicketUse = async (ticket, purchase, transaction) => {
  if (!transaction) throw new Error("recordTicketUse requiere una transacción");
  // Solo las compras pagas cuentan ingresos (igual que la reconstrucción)
  if (!purchase || purchase.status !== "completed") return;
  const deltas = new Map([[HEADER, newEntry(HEADER, { admittedTickets: 1 })]]);
  const lotId = ticket.lotId || purchase.lotId;
  if (lotId && !purchase.courtesy) {
    deltas.set(`admit:${lotId}`, newEntry("admit", { lotId, admittedTickets: 1 }));
  }
  await applyDeltas(purchase.eventId, deltas, transaction);
};

/**
 * Registrar el ingreso de un vehículo. Llamar solo si el update condicional del pase
 * ("valid" -> "used") afectó una fila
 */
const recordParkingUse = async (pass, purchase, transaction) => {
  if (!transaction) throw new Error("recordParkingUse requiere una transacción");
  if (!purchase || purchase.status !== "completed" || purchase.courtesy) return;
  const deltas = new Map([
    [`admit:${pass.lotId}`, newEntry("admit", { lotId: pass.lotId, admittedTickets: 1 })],
  ]);
  await applyDeltas(purchase.eventId, deltas, transaction);
};

// ---------------------------------------------------------------------------------------
// Lectura
// ---------------------------------------------------------------------------------------

/** Filas guardadas de un evento, tal cual (sin sumar ni agrupar), por el índice único */
const readEventTotals = async (eventId) => {
  const rows = await SalesTotal.findAll({ where: { eventId }, order: [["bucket", "ASC"]] });
  return rows.map((row) => ({
    kind: row.kind,
    lotId: row.lotId,
    lotName: row.lotName,
    packSize: row.packSize,
    discountPercent: row.discountPercent === null ? null : Number(row.discountPercent),
    // BIGINT llega como texto desde Postgres
    ...Object.fromEntries(COUNTERS.map((c) => [c, Number(row[c])])),
    lastSaleAt: row.lastSaleAt,
  }));
};

// ---------------------------------------------------------------------------------------
// Reconstrucción y verificación
// ---------------------------------------------------------------------------------------

/**
 * Recalcula las cubetas de un evento leyendo sus compras en tandas (keyset createdAt, id)
 * @returns {Promise<{ expected: Map, changedAt: ?Date }>} cubetas correctas y el `updatedAt`
 *   más nuevo de las compras y entradas leídas
 */
const computeEvent = async (eventId, transaction) => {
  const expected = new Map();
  let changedAt = null;
  let cursor = null;
  for (;;) {
    const where = { eventId };
    if (cursor) {
      where[Op.or] = [
        { createdAt: { [Op.gt]: cursor.createdAt } },
        { createdAt: cursor.createdAt, id: { [Op.gt]: cursor.id } },
      ];
    }
    const purchases = await Purchase.findAll({
      where,
      attributes: [
        "id", "status", "courtesy", "lotId", "lotName", "unitPrice", "quantity", "totalPrice",
        "createdAt", "updatedAt",
      ],
      order: [["createdAt", "ASC"], ["id", "ASC"]],
      limit: BATCH_SIZE,
      transaction,
    });
    if (!purchases.length) return { expected, changedAt };

    const ids = purchases.map((p) => p.id);
    const items = await PurchaseItem.findAll({ where: { purchaseId: ids }, transaction });
    const tickets = await Ticket.findAll({
      where: { purchaseId: ids },
      attributes: ["purchaseId", "lotId", "status", "updatedAt"],
      transaction,
    });
    const passes = await ParkingPass.findAll({
      where: { purchaseId: ids },
      attributes: ["purchaseId", "lotId", "status", "updatedAt"],
      transaction,
    });
    for (const row of [...purchases, ...tickets, ...passes]) changedAt = latest(changedAt, row.updatedAt);
    const group = (list) => {
      const map = new Map();
      for (const row of list) {
        if (!map.has(row.purchaseId)) map.set(row.purchaseId, []);
        map.get(row.purchaseId).push(row);
      }
      return map;
    };
    const itemsById = group(items);
    const ticketsById = group(tickets);
    const passesById = group(passes);

    for (const purchase of purchases) {
      const lines = itemsById.get(purchase.id) || [];
      // La fecha de la cubeta cuenta las compras de todos los estados, como el incremental
      if (!purchase.courtesy) {
        for (const line of linesOf(purchase, lines)) {
          if (!line.lotId) continue;
          const { bucket, data } = lineBucket(line);
          const entry = entryIn(expected, bucket, "line", data);
          entry.lastSaleAt = latest(entry.lastSaleAt, purchase.createdAt);
        }
      }
      const data = {
        purchase,
        lines,
        ticketCounts: countTickets(ticketsById.get(purchase.id) || []),
        parkingCounts: countParking(passesById.get(purchase.id) || []),
      };
      for (const [bucket, part] of contributionOf(data, purchase.status)) {
        const entry = entryIn(expected, bucket, part.kind, {
          lotId: part.lotId,
          lotName: part.lotName,
          packSize: part.packSize,
          discountPercent: part.discountPercent,
        });
        for (const c of COUNTERS) entry[c] += part[c];
      }
    }
    cursor = purchases[purchases.length - 1];
  }
};

const sameDate = (a, b) => (a ? new Date(a).getTime() : null) === (b ? new Date(b).getTime() : null);

// Clave de una cubeta para informar diferencias: solo tipo, ids y números (sin el nombre)
const publicKey = (bucket) => bucket.split(":").slice(0, bucket.startsWith("line:") ? 4 : 2).join(":");

const compareAndRepair = async (eventId, repair, transaction) => {
  // Se toma antes de leer: lo que se escriba sin totalizar mientras tanto queda más nuevo
  const startedAt = new Date();
  // La cabecera primero: los escritores del evento esperan hasta que termine la transacción
  await upsert(eventId, HEADER, newEntry(HEADER), { mode: "lock", transaction });
  const { expected, changedAt } = await computeEvent(eventId, transaction);
  const stored = new Map(
    (await SalesTotal.findAll({ where: { eventId }, transaction })).map((row) => [row.bucket, row])
  );

  const differences = [];
  const writes = new Map();
  for (const bucket of [...new Set([...stored.keys(), ...expected.keys()])].sort(byBucket)) {
    const row = stored.get(bucket);
    const wanted = expected.get(bucket);
    const diff = {};
    for (const c of COUNTERS) {
      const saved = Number(row ? row[c] : 0);
      const correct = wanted ? wanted[c] : 0;
      if (saved !== correct) diff[c] = { stored: saved, expected: correct };
    }
    const differs = Object.keys(diff).length > 0;
    if (differs) differences.push({ bucket: publicKey(bucket), diff });
    if (differs || (wanted && (!row || !sameDate(row.lastSaleAt, wanted.lastSaleAt)))) {
      // Una fila que ya no corresponde queda en 0 (las filas no se borran)
      writes.set(
        bucket,
        wanted ||
          newEntry(row.kind, {
            lotId: row.lotId,
            lotName: row.lotName,
            packSize: row.packSize,
            discountPercent: row.discountPercent,
            lastSaleAt: row.lastSaleAt,
          })
      );
    }
  }

  // Con compras o entradas más nuevas que la cabecera se la pone al día aunque los números
  // coincidan; si no, cada arranque volvería a reconstruir el evento
  const behind = Boolean(changedAt) && new Date(changedAt) > new Date(stored.get(HEADER).updatedAt);
  if (repair && (writes.size || behind)) {
    const header = expected.get(HEADER) || newEntry(HEADER);
    await upsert(eventId, HEADER, header, {
      mode: "set",
      version: writes.size ? 1 : 0,
      at: latest(startedAt, changedAt),
      transaction,
    });
    for (const [bucket, entry] of writes) {
      if (bucket !== HEADER) await upsert(eventId, bucket, entry, { mode: "set", transaction });
    }
  }
  return differences;
};

const auditRepair = (eventId, buckets) =>
  audit(null, {
    action: "SALES_TOTALS_REPAIR",
    entityType: "Event",
    entityId: eventId,
    eventId,
    actor: null,
    details: { buckets },
  });

/**
 * Recalcula los totalizadores de un evento desde sus compras y los compara con los guardados.
 * Sin `repair` no deja ningún cambio en la base (la transacción se revierte)
 * @param {string} eventId
 * @param {object} [options]
 * @param {boolean} [options.repair=false] reescribir las filas con lo calculado
 * @param {boolean} [options.report=true] registrar las diferencias (false en la carga inicial)
 * @param {object} [options.transaction] usar una transacción abierta (solo con `repair`)
 * @returns {Promise<{ eventId: string, differences: Array<{bucket: string, diff: object}> }>}
 */
const rebuildEvent = async (eventId, { repair = false, report = true, transaction } = {}) => {
  if (transaction && !repair) throw new Error("rebuildEvent con una transacción externa requiere repair");
  const t = transaction || (await sequelize.transaction());
  let differences;
  try {
    differences = await compareAndRepair(eventId, repair, t);
    if (!transaction) await (repair ? t.commit() : t.rollback());
  } catch (error) {
    // Si falló el commit, la transacción ya terminó
    if (!transaction && !t.finished) await t.rollback();
    throw error;
  }

  if (report && differences.length) {
    console.error(`TOTALES_DESCUADRADOS evento=${eventId} cubetas=${differences.length}`);
    // La auditoría va después del commit: un fallo suyo no puede revertir la reparación
    if (repair) {
      if (transaction) transaction.afterCommit(() => auditRepair(eventId, differences.length));
      else await auditRepair(eventId, differences.length);
    }
  }
  return { eventId, differences };
};

const distinctEventIds = async (Model, where = {}) =>
  (await Model.findAll({ where, attributes: ["eventId"], group: ["eventId"], raw: true })).map(
    (row) => row.eventId
  );

/** Eventos para la verificación completa: con compras o con totalizadores guardados */
const eventIdsToCheck = async () => [
  ...new Set([...(await distinctEventIds(Purchase)), ...(await distinctEventIds(SalesTotal))]),
];

/**
 * Eventos sin cabecera o con compras o entradas modificadas después de ella: algo escribió sin
 * totalizar (versión anterior tras revertir, deploy largo). Agrega sobre todas las compras y
 * entradas: SOLO para el arranque y el rechequeo, nunca al leer el panel. La comparación la hace
 * la base (timestamptz en Postgres; en SQLite, texto con el formato UTC de `dateValue`). No ve
 * borrados ni cambios a mano que no toquen `updatedAt`
 * @returns {Promise<Array<{ eventId: string, missing: boolean }>>} `missing` = sin cabecera
 */
const outdatedEvents = async () => {
  const rows = await sequelize.query(
    `SELECT "c"."eventId" AS "eventId", CASE WHEN "h"."id" IS NULL THEN 1 ELSE 0 END AS "missing" ` +
      `FROM (SELECT "u"."eventId", MAX("u"."updatedAt") AS "changedAt" FROM (` +
      `SELECT "eventId", "updatedAt" FROM "Purchases" ` +
      `UNION ALL SELECT "eventId", "updatedAt" FROM "Tickets" ` +
      `UNION ALL SELECT "eventId", "updatedAt" FROM "ParkingPasses") AS "u" GROUP BY "u"."eventId") AS "c" ` +
      `LEFT JOIN "SalesTotals" AS "h" ON "h"."eventId" = "c"."eventId" AND "h"."bucket" = 'event' ` +
      `WHERE "h"."id" IS NULL OR "c"."changedAt" > "h"."updatedAt"`,
    { type: QueryTypes.SELECT }
  );
  return rows.map((row) => ({ eventId: row.eventId, missing: Number(row.missing) === 1 }));
};

/**
 * Carga inicial y puesta al día: construye los eventos que no tienen cabecera y reconstruye los
 * desactualizados (estos informan sus diferencias). Idempotente. Si falla, lanza (el servidor
 * no debe arrancar)
 * @returns {Promise<number>} cantidad de eventos reconstruidos
 */
const initSalesTotals = async () => {
  const outdated = await outdatedEvents().catch((error) => {
    console.error("Error en la carga inicial de los totalizadores: no se pudieron buscar los eventos");
    throw error;
  });
  let built = 0;
  for (const { eventId, missing } of outdated) {
    try {
      await rebuildEvent(eventId, { repair: true, report: !missing });
    } catch (error) {
      console.error(`Error en la carga inicial de los totalizadores del evento ${eventId}`);
      throw error;
    }
    built++;
  }
  return built;
};

/**
 * Repara los eventos con compras o entradas modificadas desde `since` (la versión anterior pudo
 * escribir antes de una escritura nueva, que deja la cabecera al día) y los desactualizados.
 * Un evento que falla no frena a los demás
 * @returns {Promise<{ checked: number, repaired: number }>}
 */
const recheckSalesTotals = async (since) => {
  const where = { updatedAt: { [Op.gte]: since } };
  const ids = new Set([
    ...(await distinctEventIds(Purchase, where)),
    ...(await distinctEventIds(Ticket, where)),
    ...(await distinctEventIds(ParkingPass, where)),
    ...(await outdatedEvents()).map((event) => event.eventId),
  ]);
  let repaired = 0;
  for (const eventId of ids) {
    try {
      if ((await rebuildEvent(eventId, { repair: true })).differences.length) repaired++;
    } catch (error) {
      console.error(`Error al revisar los totalizadores del evento ${eventId}: ${error.name}`);
    }
  }
  return { checked: ids.size, repaired };
};

/**
 * Un único rechequeo a los SALES_TOTALS_RECHECK_MINUTES de arrancar: durante un deploy la
 * instancia anterior pudo vender o escanear sin sumar (el timer no mantiene vivo el proceso)
 */
const startSalesTotalsRecheck = (startedAt) => {
  const configured = Number(process.env.SALES_TOTALS_RECHECK_MINUTES);
  const minutes = configured > 0 ? Math.min(configured, 24 * 60) : RECHECK_DEFAULT_MINUTES;
  const since = new Date(startedAt.getTime() - RECHECK_LOOKBACK_MS);
  return setTimeout(() => {
    recheckSalesTotals(since)
      .then(({ checked, repaired }) =>
        console.log(`Totalizadores revisados: ${checked} evento(s), ${repaired} reparado(s)`)
      )
      .catch((error) => console.error(`Error al revisar los totalizadores: ${error.name}`));
  }, minutes * 60 * 1000).unref();
};

module.exports = {
  COUNTERS,
  contributionOf,
  recordPurchaseTransition,
  recordTicketUse,
  recordParkingUse,
  readEventTotals,
  rebuildEvent,
  eventIdsToCheck,
  initSalesTotals,
  recheckSalesTotals,
  startSalesTotalsRecheck,
};

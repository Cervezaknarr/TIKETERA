// utils/salesTotals.js (PC.08; PLAN.md > P-3 y P-6): reglas puras, upsert, reconstrucción,
// detección de diferencias, carga inicial, rechequeo, `totals:check` y arranque del servidor.
// SQLite en un archivo temporal (lo comparten los procesos que se lanzan acá)
const fs = require("fs");
const os = require("os");
const path = require("path");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pc08-totales-"));
process.env.TEST_DATABASE_URL = `sqlite:${path.join(TMP, "totales.sqlite")}`;
const h = require("../testHelpers/buyersHarness");

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { Sequelize } = require("sequelize");

const Purchase = require("../models/Purchase");
const PurchaseItem = require("../models/PurchaseItem");
const Ticket = require("../models/Ticket");
const SalesTotal = require("../models/SalesTotal");
const AuditLog = require("../models/AuditLog");
const salesTotals = require("../utils/salesTotals");
const { buildSalesStats } = require("../utils/salesStats");
const { generateTicketCode } = require("../utils/ticketCode");

const {
  COUNTERS, contributionOf, recordPurchaseTransition, recordTicketUse, readEventTotals, rebuildEvent,
  eventIdsToCheck, initSalesTotals, recheckSalesTotals, startSalesTotalsRecheck,
} = salesTotals;
const { newEvent, item, pay, snapshot, nonZero, assertFresh } = h;

const BACKEND = path.join(__dirname, "..");

before(h.start);
after(async () => {
  await h.stop();
  fs.rmSync(TMP, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------
// contributionOf (pura)
// ---------------------------------------------------------------------------------------

const AT = new Date("2026-03-01T10:00:00Z");
const bought = (o = {}) => ({
  courtesy: false, lotId: null, lotName: null, unitPrice: null, quantity: 1, totalPrice: 0, createdAt: AT, ...o,
});
const line = (lotId, quantity, unitPrice, o = {}) => ({
  lotId, lotName: lotId.toUpperCase(), unitPrice, quantity, packSize: null, discountPercent: null, ...o,
});
const flat = (map) =>
  Object.fromEntries([...map].map(([bucket, entry]) => [bucket, nonZero(entry)]));

const single = {
  purchase: bought({ lotId: "a", lotName: "A", unitPrice: "100.00", quantity: 2, totalPrice: "200.00" }),
  lines: [line("a", 2, "100.00")],
  ticketCounts: [{ lotId: "a", total: 2, used: 1 }],
};
const cart = {
  purchase: bought({ quantity: 7, totalPrice: 9400 }),
  lines: [
    line("a", 1, 1000),
    line("a", 4, "900.00", { packSize: 4, discountPercent: "10.00" }),
    line("b", 2, 2400),
  ],
  ticketCounts: [{ lotId: "a", total: 5, used: 2 }, { lotId: "b", total: 2, used: 0 }],
};
const legacy = {
  purchase: bought({ lotId: "a", lotName: "A", unitPrice: 33.333333, quantity: 3, totalPrice: 100 }),
  lines: [],
  ticketCounts: [{ lotId: null, total: 3, used: 2 }],
};
const noLot = {
  purchase: bought({ quantity: 3, totalPrice: "451.50" }),
  lines: [],
  ticketCounts: [{ lotId: null, total: 3, used: 1 }],
};
const gift = {
  purchase: bought({ courtesy: true, quantity: 3 }),
  lines: [],
  ticketCounts: [{ lotId: null, total: 3, used: 1 }],
};

test("contributionOf: compra suelta en cada estado", () => {
  assert.deepEqual(flat(contributionOf(single, "completed")), {
    event: { admittedTickets: 1, admittableTickets: 2, revenueCents: 20000 },
    "admit:a": { admittedTickets: 1 },
    "line:a:0:0:A": { soldTickets: 2, soldCents: 20000 },
  });
  assert.deepEqual(flat(contributionOf(single, "pending")), { "line:a:0:0:A": { pendingTickets: 2 } });
  assert.deepEqual(flat(contributionOf(single, "refunded")), { "line:a:0:0:A": { refundedTickets: 2 } });
});

test("contributionOf: carrito con pack; cubetas por lote, tipo de venta y nombre", () => {
  const sold = contributionOf(cart, "completed");
  assert.deepEqual(flat(sold), {
    event: { admittedTickets: 2, admittableTickets: 7, revenueCents: 940000 },
    "admit:a": { admittedTickets: 2 },
    "line:a:0:0:A": { soldTickets: 1, soldCents: 100000 },
    "line:a:4:1000:A": { soldTickets: 4, soldCents: 360000 },
    "line:b:0:0:B": { soldTickets: 2, soldCents: 480000 },
  });
  const pack = sold.get("line:a:4:1000:A");
  assert.deepEqual(
    [pack.kind, pack.lotId, pack.lotName, pack.packSize, pack.discountPercent, pack.lastSaleAt],
    ["line", "a", "A", 4, 10, AT]
  );
  const one = sold.get("line:a:0:0:A");
  assert.deepEqual([one.packSize, one.discountPercent], [null, null]);
});

test("contributionOf: compra vieja sin líneas (con ajuste) y sin lote", () => {
  assert.deepEqual(flat(contributionOf(legacy, "completed")), {
    event: { admittedTickets: 2, admittableTickets: 3, revenueCents: 10000, roundingCents: 1 },
    "admit:a": { admittedTickets: 2 },
    "line:a:0:0:A": { soldTickets: 3, soldCents: 9999 },
  });
  assert.deepEqual(flat(contributionOf(noLot, "completed")), {
    event: { admittedTickets: 1, admittableTickets: 3, revenueCents: 45150, noLotTickets: 3, noLotCents: 45150 },
  });
  assert.deepEqual(flat(contributionOf(noLot, "pending")), { event: { pendingNoLotTickets: 3 } });
  assert.deepEqual(flat(contributionOf(noLot, "refunded")), {});
  // `lines` ausente se trata como vacío
  assert.deepEqual(
    flat(contributionOf({ purchase: legacy.purchase }, "pending")),
    { "line:a:0:0:A": { pendingTickets: 3 } }
  );
});

test("contributionOf: ajuste negativo cuando las líneas superan el total", () => {
  const data = { purchase: bought({ quantity: 3, totalPrice: 100 }), lines: [line("a", 3, 33.34)] };
  assert.equal(contributionOf(data, "completed").get("event").roundingCents, -2);
});

test("contributionOf: cortesía paga y anulada; fallida y estados desconocidos no aportan", () => {
  assert.deepEqual(flat(contributionOf(gift, "completed")), {
    event: { admittedTickets: 1, admittableTickets: 3, courtesyTickets: 3 },
  });
  // Aunque una cortesía tuviera lote (dato anómalo), no suma ingresos a ninguna tanda
  const withLot = { purchase: bought({ courtesy: true, lotId: "a", quantity: 1 }), ticketCounts: [{ lotId: "a", total: 1, used: 1 }] };
  assert.deepEqual([...contributionOf(withLot, "completed").keys()], ["event"]);
  assert.equal(contributionOf(gift, "refunded").size, 0);
  assert.equal(contributionOf(gift, "failed").size, 0);
  for (const data of [single, cart, legacy, noLot]) {
    for (const status of ["failed", "otro", null, undefined]) {
      assert.equal(contributionOf(data, status).size, 0, String(status));
    }
  }
});

test("contributionOf: entradas sin lote usan el de la compra y no modifica los datos", () => {
  const data = {
    purchase: bought({ lotId: "z", quantity: 2, totalPrice: 20 }),
    lines: [line("z", 2, 10)],
    ticketCounts: [{ lotId: null, total: 1, used: 1 }, { lotId: "z", total: 1, used: 1 }, { lotId: "y", total: 0, used: 0 }],
  };
  const copy = structuredClone(data);
  assert.equal(contributionOf(data, "completed").get("admit:z").admittedTickets, 2);
  assert.deepEqual(data, copy);
});

test("contributionOf: la clave normaliza el % y distingue nombres; entra en STRING(200) con el peor caso", () => {
  const key = (o) =>
    [...contributionOf({ purchase: bought({ quantity: 2 }), lines: [line("a", 2, 1, o)] }, "pending").keys()][0];
  const pack = (discountPercent) => key({ packSize: 2, discountPercent });
  assert.equal(pack(7), "line:a:2:700:A");
  assert.equal(pack("7.00"), pack(7));
  assert.equal(pack(33.33), "line:a:2:3333:A");
  assert.equal(pack(0.01), "line:a:2:1:A");
  assert.equal(key({ lotName: "A: especial %_" }), "line:a:0:0:A: especial %_");
  assert.equal(key({ lotName: null }), "line:a:0:0:");
  // Sin paquete, un % suelto en la línea no abre otra cubeta
  assert.equal(key({ discountPercent: 50 }), "line:a:0:0:A");
  const worst = key({ lotId: crypto.randomUUID(), lotName: "ñ".repeat(60), packSize: 100000, discountPercent: 90 });
  assert.ok(worst.length <= 200, `${worst.length}`);
});

// ---------------------------------------------------------------------------------------
// Escritura
// ---------------------------------------------------------------------------------------

/** Compra sembrada directo en la base (sin pasar por los totalizadores) */
const seed = async (event, { items = [], tickets = 0, used = 0, ...data } = {}) => {
  const [general] = event.lots;
  const purchase = await Purchase.create({
    eventId: event.id, buyerName: "Sembrado", buyerEmail: "sembrado@test.com", status: "completed",
    lotId: general.id, lotName: "General", unitPrice: 10, quantity: 2, totalPrice: 20, ...data,
  });
  if (items.length) await PurchaseItem.bulkCreate(items.map((i) => ({ ...i, purchaseId: purchase.id })));
  if (tickets) {
    await Ticket.bulkCreate(
      Array.from({ length: tickets }, (_, i) => ({
        eventId: event.id, purchaseId: purchase.id, code: generateTicketCode(), status: i < used ? "used" : "valid",
      }))
    );
  }
  return purchase;
};

const inTransaction = (work) => h.sequelize.transaction(work);

test("cadena null -> pending -> completed -> refunded: en cada paso es igual a la reconstrucción", async () => {
  const event = await newEvent();
  const move = (purchase, from, to) =>
    inTransaction(async (transaction) => {
      await purchase.update({ status: to }, { transaction });
      await recordPurchaseTransition(purchase, from, to, transaction);
    });
  const purchase = await seed(event, { status: "pending", tickets: 2, used: 1 });
  await inTransaction((t) => recordPurchaseTransition(purchase, null, "pending", t));
  await assertFresh(event, "pending");
  await move(purchase, "pending", "completed");
  await assertFresh(event, "completed");
  await move(purchase, "completed", "refunded");
  await assertFresh(event, "refunded");
  const rows = await h.rowsByBucket(event);
  assert.deepEqual(nonZero(rows.event), {});
  assert.deepEqual(nonZero(rows[`admit:${event.lots[0].id}`]), {});
  assert.deepEqual(nonZero(rows[`line:${event.lots[0].id}:0:0:General`]), { refundedTickets: 2 });
  assert.equal(rows.event.version, 3);
});

test("lastSaleAt no retrocede al registrar una compra más vieja", async () => {
  const event = await newEvent();
  const add = async (iso) => {
    const purchase = await seed(event, { status: "pending", createdAt: new Date(iso) });
    await inTransaction((t) => recordPurchaseTransition(purchase, null, "pending", t));
    return Object.values(await h.rowsByBucket(event)).find((r) => r.kind === "line").lastSaleAt;
  };
  assert.equal(await add("2026-05-01T10:00:00.500Z"), "2026-05-01T10:00:00.500Z");
  assert.equal(await add("2026-01-01T10:00:00.000Z"), "2026-05-01T10:00:00.500Z");
  assert.equal(await add("2026-05-01T10:00:00.501Z"), "2026-05-01T10:00:00.501Z");
  await assertFresh(event, "fechas");
});

test("orden de escritura: la cabecera primero (aunque no cambie) y las cubetas por clave", async (t) => {
  const event = await newEvent([["Z"], ["A"], ["M"]]);
  const written = [];
  const real = h.sequelize.query;
  t.mock.method(h.sequelize, "query", function (sql, options) {
    if (typeof sql === "string" && sql.startsWith('INSERT INTO "SalesTotals"')) {
      assert.match(sql, /ON CONFLICT \("eventId", "bucket"\) DO UPDATE SET/);
      assert.ok(options.transaction, "dentro de la transacción");
      for (const value of options.bind) {
        if (typeof value === "string") assert.ok(!sql.includes(value) || value.length < 8, "valores por bind");
      }
      written.push(options.bind[2]);
    }
    return real.apply(this, arguments);
  });
  await pay(event, { items: event.lots.map((lot) => item(lot, 1)) });
  assert.equal(written.length, 8, "alta (4) y pago (4)");
  for (const batch of [written.slice(0, 4), written.slice(4)]) {
    assert.equal(batch[0], "event");
    assert.deepEqual(batch.slice(1), [...batch.slice(1)].sort());
  }
});

test("sin transacción no se puede registrar nada; un ingreso solo cuenta en compras pagas", async () => {
  const event = await newEvent();
  const purchase = await seed(event, { status: "pending", tickets: 1 });
  await assert.rejects(recordPurchaseTransition(purchase, null, "pending"), /transacción/);
  await assert.rejects(recordTicketUse({}, purchase), /transacción/);
  await inTransaction(async (t) => {
    await recordTicketUse({ lotId: null }, null, t);
    for (const status of ["pending", "failed", "refunded"]) {
      await recordTicketUse({ lotId: null }, { ...purchase.toJSON(), status }, t);
    }
  });
  assert.deepEqual(await snapshot(event), []);
});

test("un nombre de lote con comillas, %, _, $ y ; se guarda tal cual", async () => {
  const event = await newEvent([[`O'Brien "$1" ;--%_`]]);
  await pay(event, { items: [item(event.lots[0], 1)] });
  const row = (await readEventTotals(event.id)).find((r) => r.kind === "line");
  assert.equal(row.lotName, `O'Brien "$1" ;--%_`);
  await assertFresh(event, "nombre raro");
});

test("readEventTotals: contadores como número, solo del evento, sin ids de fila, clave ni versión", async () => {
  const event = await newEvent();
  const other = await newEvent();
  await pay(event, { items: [item(event.lots[0], 2)] });
  await pay(other, { items: [item(other.lots[0], 1)] });
  const rows = await readEventTotals(event.id);
  assert.deepEqual(rows.map((r) => r.kind), ["admit", "event", "line"].filter((k) => rows.some((r) => r.kind === k)));
  for (const row of rows) {
    assert.deepEqual(
      Object.keys(row).sort(),
      ["discountPercent", "kind", "lastSaleAt", "lotId", "lotName", "packSize", ...COUNTERS].sort()
    );
    for (const c of COUNTERS) assert.ok(Number.isInteger(row[c]), c);
    if (row.lotId) assert.equal(row.lotId, event.lots[0].id);
  }
});

// ---------------------------------------------------------------------------------------
// Reconstrucción y detección de diferencias
// ---------------------------------------------------------------------------------------

test("dos reconstrucciones seguidas no cambian nada, ni la versión; verificar no escribe", async () => {
  const event = await newEvent();
  await seed(event, { tickets: 2, used: 1 });
  await seed(event, { status: "pending" });
  await seed(event, { status: "failed" });
  await seed(event, { lotId: null, lotName: null, unitPrice: null, quantity: 3, totalPrice: 30 });

  // Verificación sin reparar sobre un evento sin totalizadores: informa y no crea la cabecera
  const dry = await rebuildEvent(event.id, { report: false });
  assert.ok(dry.differences.length > 0);
  assert.deepEqual(await snapshot(event), []);

  await rebuildEvent(event.id, { repair: true, report: false });
  const first = await snapshot(event);
  assert.ok(first.length >= 3);
  assert.deepEqual((await rebuildEvent(event.id, { repair: true })).differences, []);
  assert.deepEqual(await snapshot(event), first);
  assert.deepEqual((await rebuildEvent(event.id)).differences, []);
  assert.deepEqual(await snapshot(event), first);
  await assertFresh(event, "reconstruido");
});

test("detección: fila alterada, borrada o sobrante se informa sin datos personales y se repara", async (t) => {
  const event = await newEvent([["Nombre secreto"]]);
  const [lot] = event.lots;
  await pay(event, { items: [item(lot, 2)], buyerEmail: "secreta@test.com", buyerName: "Persona Secreta" });
  const lineBucket = `line:${lot.id}:0:0:Nombre secreto`;
  await SalesTotal.update({ soldTickets: 99, soldCents: -5 }, { where: { eventId: event.id, bucket: lineBucket } });
  await SalesTotal.update({ revenueCents: 1 }, { where: { eventId: event.id, bucket: "event" } });
  const ghostLot = crypto.randomUUID();
  await SalesTotal.create({
    eventId: event.id, bucket: `admit:${ghostLot}`, kind: "admit", lotId: ghostLot, admittedTickets: 4,
  });

  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args.join(" ")));
  const audits = () => AuditLog.findAll({ where: { action: "SALES_TOTALS_REPAIR", eventId: event.id } });

  const dry = await rebuildEvent(event.id);
  assert.deepEqual(
    Object.fromEntries(dry.differences.map((d) => [d.bucket, d.diff])),
    {
      [`admit:${ghostLot}`]: { admittedTickets: { stored: 4, expected: 0 } },
      event: { revenueCents: { stored: 1, expected: 200000 } },
      [`line:${lot.id}:0:0`]: {
        soldTickets: { stored: 99, expected: 2 },
        soldCents: { stored: -5, expected: 200000 },
      },
    }
  );
  assert.equal((await h.rowsByBucket(event))[lineBucket].soldTickets, 99, "sin reparar no cambia");
  assert.equal((await audits()).length, 0);
  assert.equal(logged.at(-1), `TOTALES_DESCUADRADOS evento=${event.id} cubetas=3`);
  assert.doesNotMatch(JSON.stringify(dry) + logged.join(), /secret/i);

  assert.equal((await rebuildEvent(event.id, { repair: true })).differences.length, 3);
  const [record, ...rest] = await audits();
  assert.equal(rest.length, 0);
  assert.deepEqual(record.details, { buckets: 3 });
  assert.equal(record.actorId, null);
  assert.deepEqual(nonZero((await h.rowsByBucket(event))[`admit:${ghostLot}`]), {}, "sobrante en 0");
  assert.deepEqual((await rebuildEvent(event.id)).differences, []);

  // Fila borrada
  await SalesTotal.destroy({ where: { eventId: event.id, bucket: lineBucket } });
  assert.equal((await rebuildEvent(event.id, { repair: true })).differences.length, 1);
  await assertFresh(event, "reparado");
});

test("si la reparación falla no deja cambios a medias", async (t) => {
  const event = await newEvent();
  await pay(event, { items: [item(event.lots[0], 2)] });
  await SalesTotal.update({ revenueCents: 1 }, { where: { eventId: event.id, bucket: "event" } });
  await SalesTotal.update({ soldTickets: 7 }, { where: { eventId: event.id, kind: "line" } });
  const damaged = await snapshot(event);
  const real = h.sequelize.query;
  t.mock.method(h.sequelize, "query", function (sql, options) {
    if (typeof sql === "string" && sql.startsWith("INSERT") && String(options.bind[2]).startsWith("line:")) {
      return Promise.reject(new Error("fallo simulado"));
    }
    return real.apply(this, arguments);
  });
  await assert.rejects(rebuildEvent(event.id, { repair: true }), /fallo simulado/);
  h.sequelize.query.mock.restore();
  assert.deepEqual(await snapshot(event), damaged);
  await assert.rejects(rebuildEvent(event.id, { transaction: {} }), /requiere repair/);
  await rebuildEvent(event.id, { repair: true, report: false });
});

test("reconstrucción por tandas: 450 compras con la misma fecha se cuentan una sola vez", async () => {
  const event = await newEvent();
  const [lot] = event.lots;
  const createdAt = new Date("2026-02-02T12:00:00.000Z");
  const purchases = Array.from({ length: 450 }, (_, i) => ({
    id: crypto.randomUUID(), eventId: event.id, buyerName: "T", buyerEmail: "t@test.com",
    status: i % 3 === 0 ? "pending" : "completed", lotId: lot.id, lotName: "General", unitPrice: 10,
    quantity: 1, totalPrice: 10, createdAt: i < 420 ? createdAt : new Date(createdAt.getTime() + i),
  }));
  await Purchase.bulkCreate(purchases);
  await rebuildEvent(event.id, { repair: true, report: false });
  const rows = await h.rowsByBucket(event);
  const row = rows[`line:${lot.id}:0:0:General`];
  assert.deepEqual(nonZero(row), { soldTickets: 300, soldCents: 300000, pendingTickets: 150 });
  assert.equal(rows.event.revenueCents, 300000);
  assert.equal(row.lastSaleAt, new Date(createdAt.getTime() + 449).toISOString());
});

// ---------------------------------------------------------------------------------------
// Carga inicial y rechequeo
// ---------------------------------------------------------------------------------------

const wipeEverything = async () => {
  for (const Model of [SalesTotal, require("../models/Scan"), Ticket, PurchaseItem]) {
    await Model.destroy({ where: {} });
  }
  await Purchase.destroy({ where: {} });
};

test("carga inicial: construye lo sembrado antes de la tabla, una sola vez y sin avisos", async (t) => {
  await wipeEverything();
  const a = await newEvent();
  const onlyFailed = await newEvent();
  const empty = await newEvent();
  const withHeader = await newEvent();
  await seed(a, { tickets: 2, used: 2 });
  await seed(a, { status: "refunded", tickets: 2 });
  await seed(a, { courtesy: true, lotId: null, lotName: null, unitPrice: null, totalPrice: 0, tickets: 2 });
  await seed(a, {
    lotId: null, lotName: "2× General", unitPrice: null, quantity: 2, totalPrice: 18, status: "completed",
    items: [{ lotId: a.lots[0].id, lotName: "General", unitPrice: 9, quantity: 2, packSize: 2, discountPercent: 10 }],
    tickets: 2,
  });
  await seed(onlyFailed, { status: "failed", lotId: null, lotName: null, unitPrice: null });
  await pay(withHeader, { items: [item(withHeader.lots[0], 1)] });
  await SalesTotal.update({ revenueCents: 5 }, { where: { eventId: withHeader.id, bucket: "event" } });
  const skipped = await snapshot(withHeader);

  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args.join(" ")));
  const audits = await AuditLog.count({ where: { action: "SALES_TOTALS_REPAIR" } });

  assert.equal(await initSalesTotals(), 2);
  await assertFresh(a, "sembrado");
  await assertFresh(onlyFailed, "solo rechazadas");
  assert.equal((await h.header(onlyFailed)).version, 0);
  assert.deepEqual(await snapshot(empty), [], "sin compras no hay cabecera");
  assert.deepEqual(await snapshot(withHeader), skipped, "con cabecera no se toca");

  const all = async () => Promise.all([a, onlyFailed, empty, withHeader].map(snapshot));
  const built = await all();
  assert.equal(await initSalesTotals(), 0);
  assert.deepEqual(await all(), built, "idempotente");
  assert.deepEqual(logged, []);
  assert.equal(await AuditLog.count({ where: { action: "SALES_TOTALS_REPAIR" } }), audits);

  const ids = await eventIdsToCheck();
  assert.deepEqual([...ids].sort(), [a.id, onlyFailed.id, withHeader.id].sort());
  await rebuildEvent(withHeader.id, { repair: true, report: false });
});

test("carga inicial: si falla un evento, lanza y no deja ese evento a medias", async (t) => {
  await wipeEverything();
  const event = await newEvent();
  await seed(event);
  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args.join(" ")));
  const real = h.sequelize.query;
  t.mock.method(h.sequelize, "query", function (sql, options) {
    if (typeof sql === "string" && sql.startsWith("INSERT") && String(options.bind[2]).startsWith("line:")) {
      return Promise.reject(new Error("fallo simulado"));
    }
    return real.apply(this, arguments);
  });
  await assert.rejects(initSalesTotals(), /fallo simulado/);
  h.sequelize.query.mock.restore();
  assert.ok(logged.some((l) => l.includes(`carga inicial`) && l.includes(event.id)));
  assert.deepEqual(await snapshot(event), [], "sin cabecera: el próximo arranque lo reintenta");
  assert.equal(await initSalesTotals(), 1);
  await assertFresh(event, "reintento");
});

test("rechequeo: repara solo lo cambiado desde la fecha; un evento que falla no frena a los demás", async (t) => {
  await wipeEverything();
  const sold = await newEvent();
  const scanned = await newEvent();
  const old = await newEvent();
  const oldScan = await seed(scanned, { tickets: 2 });
  await seed(old);
  await initSalesTotals();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const since = new Date();
  await new Promise((resolve) => setTimeout(resolve, 20));

  // Lo que haría la instancia vieja: una venta, un escaneo y nada en `old`
  await seed(sold, { tickets: 2 });
  await Ticket.update({ status: "used", usedAt: new Date() }, { where: { purchaseId: oldScan.id } });
  await SalesTotal.update({ revenueCents: 123 }, { where: { eventId: old.id, bucket: "event" } });

  t.mock.method(console, "error", () => {});
  assert.deepEqual(await recheckSalesTotals(since), { checked: 2, repaired: 2 });
  await assertFresh(sold, "venta de la instancia vieja");
  await assertFresh(scanned, "escaneo de la instancia vieja");
  assert.equal((await h.header(old)).revenueCents, 123, "sin cambios recientes no se revisa");
  assert.deepEqual(await recheckSalesTotals(since), { checked: 2, repaired: 0 });

  // Falla el primero: el segundo se repara igual
  await SalesTotal.update({ admittableTickets: 50 }, { where: { eventId: [sold.id, scanned.id], bucket: "event" } });
  const real = h.sequelize.query;
  let failedFor;
  t.mock.method(h.sequelize, "query", function (sql, options) {
    if (typeof sql === "string" && sql.startsWith("INSERT")) {
      failedFor = failedFor || options.bind[1];
      if (options.bind[1] === failedFor) return Promise.reject(new Error("fallo simulado"));
    }
    return real.apply(this, arguments);
  });
  assert.deepEqual(await recheckSalesTotals(since), { checked: 2, repaired: 1 });
  h.sequelize.query.mock.restore();
  assert.deepEqual(await recheckSalesTotals(since), { checked: 2, repaired: 1 });
});

const pause = () => new Promise((resolve) => setTimeout(resolve, 20));

test("cada escritura propia deja la cabecera al día: el arranque siguiente no reconstruye nada", async (t) => {
  await wipeEverything();
  const event = await newEvent([["General"]], { organizerId: h.users.orgA.id });
  const [lot] = event.lots;
  const behind = async () => {
    const { updatedAt } = await SalesTotal.findOne({ where: { eventId: event.id, bucket: "event" } });
    const rows = [
      ...(await Purchase.findAll({ where: { eventId: event.id } })),
      ...(await Ticket.findAll({ where: { eventId: event.id } })),
    ];
    return rows.filter((row) => row.updatedAt > updatedAt).length;
  };
  const upToDate = async (step) => {
    assert.equal(await behind(), 0, step);
    assert.equal(await initSalesTotals(), 0, step);
  };
  const ok = async (who, method, url, body) => {
    await pause();
    const res = await h.as(who, method, url, body);
    assert.ok(res.status < 300, `${url}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const checkout = async (buyerEmail) =>
    (await ok("admin", "POST", "/api/purchases/checkout", {
      eventId: event.id, buyerName: "Ana", buyerEmail, items: [item(lot, 2)],
    })).purchase;
  const hook = (purchase, status) =>
    ok("admin", "POST", "/api/purchases/webhook", { paymentGatewayId: purchase.paymentGatewayId, status });

  const paid = await checkout("uno@test.com");
  await upToDate("checkout (guarda el id de la pasarela después de los totalizadores)");
  await hook(paid, "approved");
  await upToDate("pago aprobado");
  await hook(await checkout("dos@test.com"), "rejected");
  await upToDate("pago rechazado");
  const [ticket] = await Ticket.findAll({ where: { purchaseId: paid.id } });
  await ok("admin", "POST", `/api/checkin/events/${event.id}/sync`, {
    deviceId: "d", scans: [{ id: crypto.randomUUID(), code: ticket.code, scannedAt: new Date().toISOString() }],
  });
  await upToDate("ingreso");
  await ok("orgA", "POST", `/api/purchases/event/${event.id}/${paid.id}/void`, { reason: "prueba" });
  await upToDate("anulación");
  const base = `/api/courtesies/event/${event.id}`;
  const { courtesy } = await ok("admin", "POST", base, { name: "Inv", email: "inv@test.com", quantity: 2 });
  await upToDate("cortesía");
  await ok("admin", "PUT", `${base}/${courtesy.id}`, { name: "Otra", email: "otra@test.com" });
  await upToDate("cortesía corregida");
  await ok("admin", "POST", `${base}/${courtesy.id}/void`);
  await upToDate("cortesía anulada");
  await assertFresh(event, "al final");
});

test("tras revertir o un deploy largo: el arranque reconstruye lo más nuevo que la cabecera, una vez", async (t) => {
  await wipeEverything();
  const sold = await newEvent();
  const scanned = await newEvent();
  const touched = await newEvent();
  const clean = await newEvent();
  const scannedPurchase = await seed(scanned, { tickets: 2 });
  const touchedPurchase = await seed(touched);
  await seed(clean);
  await seed(sold);
  assert.equal(await initSalesTotals(), 4);
  await pause();

  // La versión anterior escribe sin totalizar
  await seed(sold, { tickets: 2 });
  await Ticket.update({ status: "used", usedAt: new Date() }, { where: { purchaseId: scannedPurchase.id } });
  await Purchase.update({ buyerName: "Corregido" }, { where: { id: touchedPurchase.id } });
  const untouched = await snapshot(clean);
  const before = await h.header(touched);

  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args.join(" ")));
  const audits = () => AuditLog.count({ where: { action: "SALES_TOTALS_REPAIR" } });
  const audited = await audits();
  assert.equal(await initSalesTotals(), 3);
  await assertFresh(sold, "venta");
  await assertFresh(scanned, "escaneo");
  assert.deepEqual(await snapshot(clean), untouched);
  // Sin diferencias: no se informa nada ni sube la versión, solo se pone al día la fecha
  assert.equal((await h.header(touched)).version, before.version);
  assert.deepEqual(
    logged.map((l) => l.replace(/ cubetas=\d+/, "")).sort(),
    [sold.id, scanned.id].map((id) => `TOTALES_DESCUADRADOS evento=${id}`).sort()
  );
  assert.equal(await audits(), audited + 2);

  const all = async () => Promise.all([sold, scanned, touched, clean].map(snapshot));
  const repaired = await all();
  assert.equal(await initSalesTotals(), 0, "no reconstruye en cada arranque");
  assert.deepEqual(await all(), repaired);
});

test("el rechequeo también toma lo desactualizado anterior a su ventana", async (t) => {
  await wipeEverything();
  const event = await newEvent();
  await seed(event);
  await initSalesTotals();
  await pause();
  await seed(event, { tickets: 2 });
  await pause();
  t.mock.method(console, "error", () => {});
  assert.deepEqual(await recheckSalesTotals(new Date()), { checked: 1, repaired: 1 });
  await assertFresh(event, "rechequeo");
  assert.deepEqual(await recheckSalesTotals(new Date(Date.now() + 1000)), { checked: 0, repaired: 0 });
});

test("la fecha de la cabecera no retrocede y cubre compras con el reloj adelantado", async (t) => {
  await wipeEverything();
  const event = await newEvent();
  const purchase = await seed(event);
  await initSalesTotals();
  const ahead = new Date(Date.now() + 3600000);
  await h.sequelize.query('UPDATE "Purchases" SET "updatedAt" = $1 WHERE "id" = $2', {
    bind: [ahead.toISOString().replace("T", " ").replace("Z", " +00:00"), purchase.id],
  });
  t.mock.method(console, "error", () => {});
  assert.equal(await initSalesTotals(), 1);
  assert.equal(await initSalesTotals(), 0);
  const headerDate = async () =>
    (await SalesTotal.findOne({ where: { eventId: event.id, bucket: "event" } })).updatedAt.getTime();
  assert.equal(await headerDate(), ahead.getTime());
  await pay(event, { items: [item(event.lots[0], 1)] });
  assert.equal(await headerDate(), ahead.getTime(), "una escritura posterior no la atrasa");
});

test("rechequeo programado: una vez, a los minutos configurados (10 por defecto) y sin retener el proceso", async (t) => {
  const timers = [];
  let unrefs = 0;
  const original = process.env.SALES_TOTALS_RECHECK_MINUTES;
  t.after(() => {
    if (original === undefined) delete process.env.SALES_TOTALS_RECHECK_MINUTES;
    else process.env.SALES_TOTALS_RECHECK_MINUTES = original;
  });
  t.mock.method(global, "setTimeout", (fn, ms) => {
    timers.push({ fn, ms });
    return { unref() { unrefs++; return this; } };
  });
  for (const value of [undefined, "", "abc", "0", "-3", "3", "0.5", "999999"]) {
    if (value === undefined) delete process.env.SALES_TOTALS_RECHECK_MINUTES;
    else process.env.SALES_TOTALS_RECHECK_MINUTES = value;
    startSalesTotalsRecheck(new Date());
  }
  global.setTimeout.mock.restore();
  assert.deepEqual(timers.map((x) => x.ms / 60000), [10, 10, 10, 10, 10, 3, 0.5, 1440]);
  assert.equal(unrefs, timers.length);

  // Mira desde 30 minutos antes del arranque
  await wipeEverything();
  const recent = await newEvent();
  await seed(recent);
  let callback;
  t.mock.method(global, "setTimeout", (fn) => {
    callback = fn;
    return { unref() {} };
  });
  startSalesTotalsRecheck(new Date(Date.now() + 29 * 60000));
  global.setTimeout.mock.restore();
  const lines = [];
  t.mock.method(console, "error", () => {});
  const done = new Promise((resolve) => {
    t.mock.method(console, "log", (text) => {
      lines.push(String(text));
      if (/Totalizadores revisados/.test(text)) resolve();
    });
  });
  callback();
  await done;
  assert.ok(lines.includes("Totalizadores revisados: 1 evento(s), 1 reparado(s)"), lines.join("\n"));
  await assertFresh(recent, "programado");
});

// ---------------------------------------------------------------------------------------
// Procesos reales: `totals:check` y arranque del servidor
// ---------------------------------------------------------------------------------------

// Entorno mínimo y carpeta de trabajo temporal: no se carga ningún .env
const childEnv = (extra) => ({
  PATH: process.env.PATH, JWT_SECRET: "test-secret", NODE_ENV: "test", RESEND_API_KEY: "",
  PAYMENT_PROVIDER: "mock", ADMIN_EMAIL: "", ...extra,
});

// Cargar la aplicación en un proceso nuevo puede tardar bastante en discos lentos
const BOOT_MS = 240000;

const launch = (script, args, env) => {
  const child = spawn(process.execPath, [path.join(BACKEND, script), ...args], { cwd: TMP, env });
  const state = { child, output: "" };
  const collect = (chunk) => {
    state.output += chunk;
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  state.closed = new Promise((resolve) => child.on("close", (code) => resolve(code)));
  state.waitFor = (pattern, ms = BOOT_MS) =>
    new Promise((resolve, reject) => {
      const started = Date.now();
      const poll = setInterval(() => {
        if (pattern.test(state.output)) {
          clearInterval(poll);
          resolve();
        } else if (child.exitCode !== null || Date.now() - started > ms) {
          clearInterval(poll);
          reject(new Error(`No apareció ${pattern}:\n${state.output}`));
        }
      }, 25);
    });
  return state;
};

const check = async (...args) => {
  const run = launch("scripts/totalsCheck.js", args, childEnv({ DATABASE_URL: process.env.DATABASE_URL }));
  return { code: await run.closed, output: run.output };
};

test("totals:check informa la cubeta (código 1), --repair la corrige (0) y después queda limpio", async () => {
  await wipeEverything();
  const event = await newEvent([["Nombre secreto"]]);
  const clean = await newEvent();
  const [lot] = event.lots;
  await pay(event, { items: [item(lot, 2)], buyerEmail: "secreta@test.com" });
  await pay(clean, { items: [item(clean.lots[0], 1)] });
  await SalesTotal.update({ soldTickets: 5 }, { where: { eventId: event.id, kind: "line" } });
  const damaged = await snapshot(event);

  const dry = await check();
  assert.equal(dry.code, 1, dry.output);
  assert.match(dry.output, new RegExp(`Evento ${event.id}: 1 cubeta\\(s\\) con diferencias\\n`));
  assert.ok(dry.output.includes(`line:${lot.id}:0:0: soldTickets guardado=5 correcto=2`), dry.output);
  assert.ok(dry.output.includes(`Evento ${clean.id}: sin diferencias`));
  assert.match(dry.output, /Eventos revisados: 2\. Con diferencias: 1/);
  assert.doesNotMatch(dry.output, /secret/i);
  assert.deepEqual(await snapshot(event), damaged, "sin --repair solo lee");

  const repair = await check("--event", event.id, "--repair");
  assert.equal(repair.code, 0, repair.output);
  assert.match(repair.output, /\(reparadas\)/);
  assert.match(repair.output, /Eventos revisados: 1\. Con diferencias: 1/);
  assert.ok(!repair.output.includes(clean.id), "--event revisa solo ese evento");
  assert.equal(await AuditLog.count({ where: { action: "SALES_TOTALS_REPAIR", eventId: event.id } }), 1);

  const again = await check();
  assert.equal(again.code, 0, again.output);
  await assertFresh(event, "reparado por el script");
});

test("totals:check con argumentos o evento inválidos sale con 2 y no cambia nada", async () => {
  const cases = [["--event"], ["--event", "123"], ["--reparar"], ["--event", crypto.randomUUID()]];
  const runs = await Promise.all(cases.map((args) => check(...args)));
  runs.forEach((run, i) => assert.equal(run.code, 2, `${cases[i].join(" ")}: ${run.output}`));
});

test("arranque real: carga inicial antes de escuchar, no se repite y el rechequeo repara una vez", async (t) => {
  await wipeEverything();
  const event = await newEvent();
  await seed(event, { tickets: 2, used: 1 });
  const server = () =>
    launch("server.js", [], childEnv({
      DATABASE_URL: process.env.DATABASE_URL, DB_SYNC_ALTER: "false", PORT: "0",
      SALES_TOTALS_RECHECK_MINUTES: "0.05",
    }));

  const first = server();
  t.after(() => first.child.kill());
  await first.waitFor(/Servidor corriendo/);
  const built = first.output.indexOf("Totalizadores de ventas construidos: 1 evento(s)");
  assert.ok(built >= 0 && built < first.output.indexOf("Servidor corriendo"), first.output);
  await assertFresh(event, "arranque");
  await seed(event, { tickets: 2 }); // escribe "la instancia vieja"
  await first.waitFor(/Totalizadores revisados: 1 evento\(s\), 1 reparado\(s\)/);
  assert.match(first.output, new RegExp(`TOTALES_DESCUADRADOS evento=${event.id} cubetas=\\d+`));
  first.child.kill();
  await first.closed;
  await assertFresh(event, "tras el rechequeo");

  const rows = await snapshot(event);
  const second = server();
  t.after(() => second.child.kill());
  await second.waitFor(/Totalizadores revisados: \d+ evento\(s\), 0 reparado\(s\)/);
  assert.doesNotMatch(second.output, /construidos|DESCUADRADOS/);
  second.child.kill();
  await second.closed;
  assert.deepEqual(await snapshot(event), rows);
});

test("arranque real: si la carga inicial falla, el servicio no arranca", async (t) => {
  await wipeEverything();
  const event = await newEvent();
  await seed(event);
  // Copia de la base con compras sin totalizar y una tabla incompleta: la escritura falla
  const file = path.join(TMP, "rota.sqlite");
  fs.copyFileSync(path.join(TMP, "totales.sqlite"), file);
  const url = `sqlite:${file}`;
  // Con `storage` y no la URL: en Windows la "C:" de la ruta se tomaba como servidor
  const broken = new Sequelize({ dialect: "sqlite", storage: file, logging: false });
  await broken.query('DROP TABLE "SalesTotals"');
  // Con `updatedAt`: la búsqueda de desactualizados funciona y lo que falla es la escritura
  await broken.query('CREATE TABLE "SalesTotals" ("id" TEXT, "eventId" TEXT, "bucket" TEXT, "updatedAt" TEXT)');
  await broken.close();

  const failing = launch("server.js", [], childEnv({ DATABASE_URL: url, DB_SYNC_ALTER: "false", PORT: "0" }));
  t.after(() => failing.child.kill());
  const timeout = setTimeout(() => failing.child.kill(), BOOT_MS);
  const code = await failing.closed;
  clearTimeout(timeout);
  assert.equal(code, 1, failing.output);
  assert.ok(failing.output.includes(`Error en la carga inicial de los totalizadores del evento ${event.id}`), failing.output);
  assert.match(failing.output, /Error al iniciar el servidor/);
  assert.doesNotMatch(failing.output, /Servidor corriendo/);
});

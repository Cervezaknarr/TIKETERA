// Estadísticas de ventas de punta a punta (ES.03; PLAN.md > E-3, E-4 y P-5), con SQLite en
// memoria y pasarela mock. Salen de los totalizadores guardados (GET .../stats): en cada pedido
// se comprueba que coinciden con la reconstrucción y con `buildSalesStats` sobre las compras
process.env.DATABASE_URL = "sqlite::memory:";
process.env.JWT_SECRET = "test-secret";
process.env.NODE_ENV = "test";
process.env.RESEND_API_KEY = ""; // Email inactivo
process.env.PAYMENT_PROVIDER = "mock";
// Valores fijos para que no influya el .env local (dotenv no pisa lo ya definido)
process.env.MAX_TICKETS_PER_PURCHASE = "10";
process.env.MAX_PENDING_PER_EMAIL = "5";
process.env.MAX_PENDING_LOT_PERCENT = "40";
process.env.PAYMENT_WINDOW_MINUTES = "";
process.env.PURCHASE_HOLD_MINUTES = "";
process.env.RATE_LIMIT_CHECKOUT_MAX = "0";
process.env.RATE_LIMIT_WEBHOOK_MAX = "0";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");

const app = require("../server");
const { sequelize } = require("../config/database");
const User = require("../models/User");
const Event = require("../models/Event");
const Lot = require("../models/Lot");
const Purchase = require("../models/Purchase");
const PurchaseItem = require("../models/PurchaseItem");
const Ticket = require("../models/Ticket");
const StaffEvent = require("../models/StaffEvent");
const SalesTotal = require("../models/SalesTotal");
const { releaseExpiredPurchases } = require("../utils/purchases");
const { rebuildEvent } = require("../utils/salesTotals");
const { buildSalesStats } = require("../utils/salesStats");
const { withLots } = require("../utils/lots");
const { salesStatsFromTotals } = require("../testHelpers/frontendStats");
const { generateTicketCode } = require("../utils/ticketCode");

let server;
let baseUrl;
const users = {};
const tokens = {};
let n = 0;

const sign = (user) => jwt.sign({ id: user.id, v: user.tokenVersion }, process.env.JWT_SECRET);

const call = async (method, path, { token, body } = {}) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const as = (who, method, path, body) => call(method, path, { token: tokens[who], body });

// Evento creado directo en la base. `defs`: [nombre, opciones del lote]
const newEvent = async (defs = [["General"]], extra = {}) => {
  const event = await Event.create({
    title: `Evento ${++n}`, description: "Prueba", date: new Date(Date.now() + 86400000),
    location: "Salón", userId: users.admin.id, ...extra,
  });
  event.lots = [];
  for (const [position, [name, options = {}]] of defs.entries()) {
    const quantity = options.quantity ?? 100;
    event.lots.push(
      await Lot.create({
        eventId: event.id, name, price: 1000, position, ...options, quantity, ticketsAvailable: quantity,
      })
    );
  }
  return event;
};

const newPack = async (event, lot, quantity, discountPercent) => {
  const res = await as("admin", "POST", `/api/events/${event.id}/packs`, {
    lotId: lot.id, quantity, discountPercent,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.pack;
};

// Checkout real; deja la compra pendiente
const checkout = async (event, body) => {
  const res = await call("POST", "/api/purchases/checkout", {
    body: { eventId: event.id, buyerName: "Ana Compradora", buyerEmail: `comprador${++n}@test.com`, ...body },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.purchase;
};
const hook = async (purchase, status) => {
  const res = await call("POST", "/api/purchases/webhook", {
    body: { paymentGatewayId: purchase.paymentGatewayId, status },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res;
};
const pay = async (event, body) => {
  const purchase = await checkout(event, body);
  await hook(purchase, "approved");
  return purchase;
};
const item = (lot, quantity) => ({ lotId: lot.id, quantity });

const voidFromPanel = async (event, purchase, who = "admin") => {
  const res = await as(who, "POST", `/api/purchases/event/${event.id}/${purchase.id}/void`, {
    reason: "Devolución de prueba",
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
};

const cents = (value) => Math.round(Number(value) * 100);

// Lo mismo calculado leyendo todas las compras (como se hacía antes de los totalizadores)
const statsFromPurchases = async (event) => {
  const purchases = await Purchase.findAll({
    where: { eventId: event.id },
    include: [{ model: Ticket }, { model: PurchaseItem, as: "items" }],
    order: [["createdAt", "DESC"]],
  });
  const { lots, packs } = await withLots(await Event.findByPk(event.id), { admin: true });
  const lockedIds = lots.filter((lot) => lot.locked).map((lot) => lot.id);
  return buildSalesStats({ lots, lockedIds, packs, purchases });
};

// Para los datos sembrados o tocados a mano en la base, que no pasan por los totalizadores
const rebuild = (event) => rebuildEvent(event.id, { repair: true, report: false });

// Pide las estadísticas y la lista, y verifica siempre los invariantes de E-3
const panel = async (event, who = "admin") => {
  assert.deepEqual((await rebuildEvent(event.id)).differences, [], "totalizadores al día");
  const totals = await as(who, "GET", `/api/purchases/event/${event.id}/stats`);
  assert.equal(totals.status, 200, JSON.stringify(totals.body));
  assert.ok(totals.body.rows, "la respuesta trae las filas");
  const stats = salesStatsFromTotals(totals.body);
  assert.deepEqual(stats, await statsFromPurchases(event));
  const res = await as(who, "GET", `/api/purchases/event/${event.id}`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const noLot = stats.noLot || { sold: 0, revenue: 0 };
  assert.equal(stats.lots.reduce((s, l) => s + l.sold, 0) + noLot.sold, stats.totals.sold);
  assert.equal(
    stats.lots.reduce((s, l) => s + cents(l.revenue), 0) +
      cents(noLot.revenue) + cents(stats.roundingAdjustment),
    cents(stats.totals.revenue)
  );
  for (const row of stats.lots) {
    assert.equal(row.breakdown.reduce((s, b) => s + b.tickets, 0), row.sold, row.name);
    assert.equal(row.breakdown.reduce((s, b) => s + cents(b.revenue), 0), cents(row.revenue), row.name);
  }
  return { stats, purchases: res.body.purchases };
};

// Control de cuadre de E-3 (solo vale con datos creados por el checkout)
const assertStockMatches = (stats) => {
  for (const row of stats.lots.filter((l) => !l.deleted)) {
    assert.equal(row.quantity - row.available, row.sold + row.pending + row.refunded, `cuadre ${row.name}`);
  }
};

const rowOf = (stats, lot) => stats.lots.find((l) => l.lotId === lot.id);
const singleOf = (row) => row.breakdown.find((b) => b.kind === "single");
const packsOf = (row) => row.breakdown.filter((b) => b.kind === "pack");

const scan = async (event, code) => {
  const res = await as("staff", "POST", `/api/checkin/events/${event.id}/sync`, {
    deviceId: "puerta-1",
    scans: [{ id: crypto.randomUUID(), code, scannedAt: new Date().toISOString() }],
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.results[0].result;
};

before(async () => {
  await sequelize.sync({ force: true });
  const create = (name, role) =>
    User.create({ name, email: `${name}@test.com`, password: "secret123", role });
  users.admin = await create("admin", "admin");
  users.orgA = await create("orga", "organizer");
  users.orgB = await create("orgb", "organizer");
  users.staff = await create("puerta", "staff");
  for (const [key, user] of Object.entries(users)) tokens[key] = sign(user);
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  await sequelize.close();
});

test("1. tandas sin ventas: todas en orden con 0 y estados En venta / Próximamente / En venta", async () => {
  const created = await as("admin", "POST", "/api/events", {
    title: "Tandas sin ventas", description: "x", location: "Club", status: "published",
    date: new Date(Date.now() + 86400000).toISOString(),
    lots: [
      { name: "General 1", price: 1000, quantity: 3 },
      { name: "General 2", price: 1500, quantity: 5, afterPrevious: true },
      { name: "VIP", price: 3000, quantity: 7 },
    ],
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const event = created.body.event;
  const [g1, g2, vip] = event.lots;

  const { stats, purchases } = await panel(event);
  assert.deepEqual(purchases, []);
  assert.deepEqual(stats.totals, {
    sold: 0, revenue: 0, courtesies: 0, admitted: 0, admittable: 0, available: 15, pending: 0,
  });
  assert.equal(stats.noLot, null);
  assert.equal(stats.roundingAdjustment, 0);
  assert.deepEqual(
    stats.lots.map((l) => [l.name, l.position, l.status, l.quantity, l.available, l.sold, l.revenue]),
    [
      ["General 1", 0, "on_sale", 3, 3, 0, 0],
      ["General 2", 1, "locked", 5, 5, 0, 0],
      ["VIP", 2, "on_sale", 7, 7, 0, 0],
    ]
  );
  assert.deepEqual(Object.keys(stats.lots[0]).sort(), [
    "admitted", "available", "breakdown", "deleted", "lotId", "name", "pending", "position",
    "quantity", "refunded", "revenue", "sold", "soldAs", "status",
  ]);
  for (const row of stats.lots) {
    assert.equal(row.deleted, false);
    assert.deepEqual(row.soldAs, []);
    assert.deepEqual(row.breakdown, [{ kind: "single", tickets: 0, revenue: 0 }]);
  }

  // Al agotarse la primera tanda, la segunda pasa a la venta
  await pay(event, { items: [item(g1, 3)] });
  const sold = (await panel(event)).stats;
  assert.deepEqual(sold.lots.map((l) => l.status), ["sold_out", "on_sale", "on_sale"]);
  assert.equal(sold.totals.available, 12);

  // El orden de las estadísticas sigue al orden del evento
  const reorder = await as("admin", "PUT", `/api/events/${event.id}/lots-order`, {
    order: [vip.id, g1.id, g2.id],
  });
  assert.equal(reorder.status, 200);
  const reordered = (await panel(event)).stats;
  assert.deepEqual(reordered.lots.map((l) => l.name), ["VIP", "General 1", "General 2"]);
  assertStockMatches(reordered);
});

test("2. suelta, pack, suelta + pack del mismo lote y carrito de dos lotes", async () => {
  const event = await newEvent([["General", { price: 1000 }], ["VIP", { price: 3000 }]]);
  const [general, vip] = event.lots;
  const pack = await newPack(event, general, 4, 10);
  const packs = [{ packId: pack.id, count: 1 }];

  await pay(event, { items: [item(general, 2)] });
  await pay(event, { packs });
  await pay(event, { items: [item(general, 1)], packs: [{ packId: pack.id, count: 2 }] });
  await pay(event, { items: [item(general, 1), item(vip, 3)] });

  const { stats, purchases } = await panel(event);
  const g = rowOf(stats, general);
  assert.equal(g.sold, 16);
  assert.equal(g.revenue, 4 * 1000 + 12 * 900);
  assert.deepEqual(g.breakdown, [
    { kind: "single", tickets: 4, revenue: 4000 },
    { kind: "pack", packSize: 4, discountPercent: 10, packs: 3, tickets: 12, revenue: 10800, offered: true },
  ]);
  const v = rowOf(stats, vip);
  assert.equal(v.sold, 3);
  assert.equal(v.revenue, 9000);
  assert.deepEqual(v.breakdown, [{ kind: "single", tickets: 3, revenue: 9000 }]);
  assert.deepEqual(stats.totals, {
    sold: 19, revenue: 23800, courtesies: 0, admitted: 0, admittable: 19, available: 181, pending: 0,
  });
  assert.equal(stats.noLot, null);
  assert.equal(stats.roundingAdjustment, 0);
  assertStockMatches(stats);

  // La lista de compras es la de siempre: solo se sumó lotId en líneas y entradas, sin
  // duplicados por el cruce de líneas × entradas
  assert.equal(purchases.length, 4);
  assert.equal(purchases.reduce((s, p) => s + p.Tickets.length, 0), 19);
  assert.equal(purchases.reduce((s, p) => s + p.items.length, 0), 6);
  for (const purchase of purchases) {
    for (const line of purchase.items) {
      assert.deepEqual(
        Object.keys(line).filter((k) => k !== "id").sort(),
        ["discountPercent", "kind", "lotId", "lotName", "packSize", "quantity", "unitPrice"]
      );
      assert.ok([general.id, vip.id].includes(line.lotId));
    }
    for (const ticket of purchase.Tickets) {
      assert.deepEqual(
        Object.keys(ticket).filter((k) => k !== "id").sort(),
        ["code", "holderName", "lotId", "lotName", "status", "usedAt"]
      );
      assert.ok([general.id, vip.id].includes(ticket.lotId));
    }
  }
});

test("3. pack editado después de vender: dos filas, la vieja sin oferta; pack sin ventas en 0", async () => {
  const event = await newEvent([["General"]]);
  const [general] = event.lots;
  const pack = await newPack(event, general, 4, 10);
  await pay(event, { packs: [{ packId: pack.id, count: 1 }] });

  const edit = await as("admin", "PUT", `/api/events/${event.id}/packs/${pack.id}`, { discountPercent: 20 });
  assert.equal(edit.status, 200, JSON.stringify(edit.body));
  await newPack(event, general, 2, 5);

  let row = rowOf((await panel(event)).stats, general);
  assert.deepEqual(packsOf(row), [
    { kind: "pack", packSize: 2, discountPercent: 5, packs: 0, tickets: 0, revenue: 0, offered: true },
    { kind: "pack", packSize: 4, discountPercent: 10, packs: 1, tickets: 4, revenue: 3600, offered: false },
    { kind: "pack", packSize: 4, discountPercent: 20, packs: 0, tickets: 0, revenue: 0, offered: true },
  ]);

  await pay(event, { packs: [{ packId: pack.id, count: 2 }] });
  row = rowOf((await panel(event)).stats, general);
  assert.deepEqual(
    packsOf(row).map((r) => [r.packSize, r.discountPercent, r.packs, r.revenue, r.offered]),
    [[2, 5, 0, 0, true], [4, 10, 1, 3600, false], [4, 20, 2, 6400, true]]
  );

  // Borrar el pack deja sus ventas como «ya no está a la venta»
  const del = await as("admin", "DELETE", `/api/events/${event.id}/packs/${pack.id}`);
  assert.equal(del.status, 200);
  const { stats } = await panel(event);
  assert.deepEqual(
    packsOf(rowOf(stats, general)).map((r) => [r.discountPercent, r.tickets, r.offered]),
    [[5, 0, true], [10, 4, false], [20, 8, false]]
  );
  assertStockMatches(stats);
});

test("4. descuentos que redondean: centavos exactos por fila y suma igual al recaudado", async () => {
  const event = await newEvent([["Redonda", { price: 3333 }], ["Centavos", { price: 33.33 }]]);
  const [a, b] = event.lots;
  const packA = await newPack(event, a, 3, 7);
  const packB = await newPack(event, b, 3, 7);

  await pay(event, { packs: [{ packId: packA.id, count: 1 }] });
  await pay(event, { items: [item(a, 1), item(b, 3)], packs: [{ packId: packB.id, count: 2 }] });
  await pay(event, { items: [item(b, 1)] });

  const { stats } = await panel(event);
  const rowA = rowOf(stats, a);
  assert.equal(singleOf(rowA).revenue, 3333);
  assert.equal(packsOf(rowA)[0].revenue, 9299.07); // 3 × 3099,69
  assert.equal(rowA.revenue, 12632.07);
  const rowB = rowOf(stats, b);
  assert.equal(singleOf(rowB).revenue, 133.32); // 4 × 33,33
  assert.equal(packsOf(rowB)[0].revenue, 186); // 33,33 − 7 % = 31,00 × 6
  assert.equal(rowB.revenue, 319.32);
  assert.equal(stats.totals.revenue, 12951.39);
  assert.equal(stats.roundingAdjustment, 0);
  assertStockMatches(stats);
});

test("5. compras viejas sin líneas: con lote suman como sueltas; sin lote van a «Sin lote»", async () => {
  const event = await newEvent([["General"]]);
  const [general] = event.lots;
  const old = async (data, tickets) => {
    const purchase = await Purchase.create({
      eventId: event.id, buyerName: "Viejo", buyerEmail: "viejo@test.com", status: "completed", ...data,
    });
    for (let i = 0; i < tickets; i++) {
      await Ticket.create({ eventId: event.id, purchaseId: purchase.id, code: generateTicketCode() });
    }
  };
  await old({ lotId: general.id, lotName: "General", unitPrice: 800, quantity: 2, totalPrice: 1600 }, 2);
  await old({ quantity: 3, totalPrice: 1500.5 }, 3);
  // Unitario con más de 2 decimales (como el de la migración a lotes): sale el ajuste
  await old({ lotId: general.id, lotName: "General", unitPrice: 33.333333, quantity: 3, totalPrice: 100 }, 3);
  await pay(event, { items: [item(general, 1)] });
  await rebuild(event);

  const { stats } = await panel(event);
  const g = rowOf(stats, general);
  assert.equal(g.sold, 6);
  assert.equal(g.revenue, 1600 + 99.99 + 1000);
  assert.deepEqual(g.breakdown, [{ kind: "single", tickets: 6, revenue: 2699.99 }]);
  assert.deepEqual(stats.noLot, { sold: 3, revenue: 1500.5 });
  assert.equal(stats.roundingAdjustment, 0.01);
  assert.equal(stats.totals.sold, 9);
  assert.equal(stats.totals.revenue, 4200.5);
  assert.equal(stats.totals.admittable, 9);
  assert.equal(stats.lots.length, 1);
});

test("6. cortesía: suma a cortesías e ingresos, no a vendidas ni a ninguna tanda; anulada desaparece", async () => {
  const event = await newEvent([["General"]]);
  const [general] = event.lots;
  await StaffEvent.create({ userId: users.staff.id, eventId: event.id });
  await pay(event, { items: [item(general, 1)] });
  const created = await as("admin", "POST", `/api/courtesies/event/${event.id}`, {
    name: "Invitada", email: "invitada@test.com", quantity: 3,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { courtesy } = created.body;
  assert.equal(await scan(event, courtesy.Tickets[0].code), "admitted");

  let { stats, purchases } = await panel(event);
  assert.equal(purchases.length, 2, "la cortesía sigue en la lista");
  assert.deepEqual(stats.totals, {
    sold: 1, revenue: 1000, courtesies: 3, admitted: 1, admittable: 4, available: 99, pending: 0,
  });
  assert.equal(stats.noLot, null);
  assert.equal(stats.roundingAdjustment, 0);
  assert.equal(stats.lots.length, 1);
  const row = rowOf(stats, general);
  assert.deepEqual([row.sold, row.revenue, row.admitted, row.refunded], [1, 1000, 0, 0]);
  assertStockMatches(stats);

  const voided = await as("admin", "POST", `/api/courtesies/event/${event.id}/${courtesy.id}/void`);
  assert.equal(voided.status, 200, JSON.stringify(voided.body));
  ({ stats } = await panel(event));
  assert.deepEqual(stats.totals, {
    sold: 1, revenue: 1000, courtesies: 0, admitted: 0, admittable: 1, available: 99, pending: 0,
  });
  assert.equal(stats.noLot, null);
  assert.equal(rowOf(stats, general).refunded, 0);
  assertStockMatches(stats);
});

test("7. en pago, rechazada, vencida, aprobación tardía y devoluciones, con el cuadre por tanda", async () => {
  const event = await newEvent([["General"], ["VIP", { price: 3000 }]]);
  const [general, vip] = event.lots;
  const pack = await newPack(event, general, 2, 10);

  await pay(event, { items: [item(general, 1)] });
  const panelVoid = await pay(event, { items: [item(general, 2), item(vip, 1)] });
  const gatewayRefund = await pay(event, { packs: [{ packId: pack.id, count: 1 }] });
  const pending = await checkout(event, { items: [item(general, 3)], packs: [{ packId: pack.id, count: 1 }] });
  const rejected = await checkout(event, { items: [item(general, 4), item(vip, 2)] });
  const expired = await checkout(event, { items: [item(vip, 4)] });
  await hook(rejected, "rejected");
  await Purchase.update(
    { createdAt: new Date(Date.now() - 24 * 60 * 60 * 1000) },
    { where: { id: expired.id } }
  );
  assert.equal(await releaseExpiredPurchases(), 1);

  let { stats } = await panel(event);
  assert.equal(stats.totals.sold, 6);
  assert.equal(stats.totals.revenue, 1000 + 5000 + 1800);
  assert.equal(stats.totals.pending, 5);
  assert.equal(rowOf(stats, general).pending, 5);
  assert.equal(rowOf(stats, vip).pending, 0);
  assert.equal(rowOf(stats, vip).sold, 1);
  assert.equal(rowOf(stats, general).refunded, 0);
  assertStockMatches(stats);

  await voidFromPanel(event, panelVoid);
  await hook(gatewayRefund, "refunded");

  ({ stats } = await panel(event));
  const g = rowOf(stats, general);
  assert.deepEqual([g.sold, g.revenue, g.pending, g.refunded, g.available], [1, 1000, 5, 4, 90]);
  assert.deepEqual(g.breakdown, [
    { kind: "single", tickets: 1, revenue: 1000 },
    { kind: "pack", packSize: 2, discountPercent: 10, packs: 0, tickets: 0, revenue: 0, offered: true },
  ]);
  const v = rowOf(stats, vip);
  assert.deepEqual([v.sold, v.revenue, v.pending, v.refunded, v.available], [0, 0, 0, 1, 99]);
  assert.deepEqual(stats.totals, {
    sold: 1, revenue: 1000, courtesies: 0, admitted: 0, admittable: 1, available: 189, pending: 5,
  });
  assertStockMatches(stats);

  // La pendiente se paga y la vencida se aprueba tarde: las dos pasan a vendidas
  await hook(pending, "approved");
  await hook(expired, "approved");
  ({ stats } = await panel(event));
  assert.equal(stats.totals.sold, 10);
  assert.equal(stats.totals.pending, 0);
  assert.equal(stats.totals.revenue, 1000 + 3000 + 1800 + 12000);
  assert.equal(rowOf(stats, vip).sold, 4);
  assertStockMatches(stats);
});

test("8. lote renombrado muestra «vendida como»; dos lotes con el mismo nombre quedan separados", async () => {
  const event = await newEvent([["Preventa"]]);
  const [first] = event.lots;
  await pay(event, { items: [item(first, 2)] });
  const rename = await as("admin", "PUT", `/api/events/${event.id}/lots/${first.id}`, { name: "General" });
  assert.equal(rename.status, 200);
  await pay(event, { items: [item(first, 1)] });

  let row = rowOf((await panel(event)).stats, first);
  assert.equal(row.name, "General");
  assert.deepEqual(row.soldAs, ["Preventa"]);
  assert.equal(row.sold, 3);

  // La API no deja repetir nombres: se arma en la base (datos viejos o carrera)
  const twin = await Lot.create({
    eventId: event.id, name: "General", price: 2000, quantity: 10, ticketsAvailable: 10, position: 1,
  });
  await pay(event, { items: [item(twin, 4)] });
  const { stats } = await panel(event);
  assert.deepEqual(stats.lots.map((l) => [l.lotId, l.name, l.sold, l.revenue]), [
    [first.id, "General", 3, 3000],
    [twin.id, "General", 4, 8000],
  ]);
  assert.deepEqual(stats.lots.map((l) => l.soldAs), [["Preventa"], []]);
  assertStockMatches(stats);
});

test("9. lotes borrados con ventas (carrito y suelta + pack) salen al final como grupo borrado", async () => {
  const event = await newEvent([["Zeta"], ["Queda", { price: 500 }], ["Alfa", { price: 2000 }]]);
  const [zeta, kept, alfa] = event.lots;
  const pack = await newPack(event, alfa, 2, 10);

  await pay(event, { items: [item(zeta, 2), item(kept, 1)] });
  // Suelta + pack del mismo lote: la compra tampoco queda con lotId
  const mixed = await pay(event, { items: [item(alfa, 1)], packs: [{ packId: pack.id, count: 1 }] });
  await checkout(event, { items: [item(zeta, 1), item(kept, 1)] });
  assert.equal((await Purchase.findByPk(mixed.id)).lotId, null);

  const { purchases } = await panel(event);
  const ticket = purchases.flatMap((p) => p.Tickets).find((t) => t.lotId === zeta.id);
  await StaffEvent.create({ userId: users.staff.id, eventId: event.id });
  assert.equal(await scan(event, ticket.code), "admitted");

  // Borrado por la API (hoy permitido: DE-6 / ES.08)
  for (const lot of [zeta, alfa]) {
    const del = await as("admin", "DELETE", `/api/events/${event.id}/lots/${lot.id}`);
    assert.equal(del.status, 200, JSON.stringify(del.body));
  }

  const { stats } = await panel(event);
  assert.deepEqual(
    stats.lots.map((l) => [l.lotId, l.name, l.deleted, l.status, l.position, l.quantity, l.available]),
    [
      [kept.id, "Queda", false, "on_sale", 1, 100, 98],
      [alfa.id, "Alfa", true, null, null, null, null],
      [zeta.id, "Zeta", true, null, null, null, null],
    ]
  );
  const gone = rowOf(stats, alfa);
  assert.deepEqual([gone.sold, gone.revenue, gone.soldAs], [3, 5600, []]);
  assert.deepEqual(gone.breakdown, [
    { kind: "single", tickets: 1, revenue: 2000 },
    { kind: "pack", packSize: 2, discountPercent: 10, packs: 1, tickets: 2, revenue: 3600, offered: false },
  ]);
  const z = rowOf(stats, zeta);
  assert.deepEqual([z.sold, z.revenue, z.pending, z.admitted], [2, 2000, 1, 1]);
  assert.deepEqual(stats.totals, {
    sold: 6, revenue: 8100, courtesies: 0, admitted: 1, admittable: 6, available: 98, pending: 2,
  });
});

test("10. ingresos por tanda tras el check-in; entradas viejas sin lote usan el de la compra", async () => {
  const event = await newEvent([["General"], ["VIP", { price: 3000 }]]);
  const [general, vip] = event.lots;
  await StaffEvent.create({ userId: users.staff.id, eventId: event.id });
  const cart = await pay(event, { items: [item(general, 2), item(vip, 2)] });
  const old = await pay(event, { items: [item(vip, 2)] });
  // Como una compra anterior a los carritos: sin líneas ni lote en las entradas
  await PurchaseItem.destroy({ where: { purchaseId: old.id } });
  await Ticket.update({ lotId: null }, { where: { purchaseId: old.id } });
  await rebuild(event);

  const codes = async (purchaseId, where = {}) =>
    (await Ticket.findAll({ where: { purchaseId, ...where } })).map((t) => t.code);
  const [g1] = await codes(cart.id, { lotId: general.id });
  const [v1, v2] = await codes(cart.id, { lotId: vip.id });
  const [o1] = await codes(old.id);
  for (const code of [g1, v1, v2, o1]) assert.equal(await scan(event, code), "admitted");
  assert.equal(await scan(event, g1), "duplicate");

  let { stats } = await panel(event);
  assert.equal(rowOf(stats, general).admitted, 1);
  assert.equal(rowOf(stats, vip).admitted, 3);
  assert.equal(rowOf(stats, vip).sold, 4);
  assert.equal(stats.totals.admitted, 4);
  assert.equal(stats.totals.admittable, 6);

  // Anulada con entradas ya usadas: sale de ingresaron y de vendidas, pasa a devueltas
  await voidFromPanel(event, cart);
  ({ stats } = await panel(event));
  assert.equal(rowOf(stats, general).admitted, 0);
  assert.equal(rowOf(stats, vip).admitted, 1);
  assert.equal(rowOf(stats, general).refunded, 2);
  assert.equal(rowOf(stats, vip).refunded, 2);
  assert.equal(stats.totals.admitted, 1);
  assert.equal(stats.totals.admittable, 2);
  assertStockMatches(stats);
});

test("si falla la lectura de los totalizadores: 200 con rows null, la lista funciona y el log no lleva el email", async (t) => {
  const event = await newEvent([["General"]], { organizerId: users.orgA.id });
  await pay(event, { items: [item(event.lots[0], 2)] });
  const path = `/api/purchases/event/${event.id}/stats`;
  const keys = ["generatedAt", "lots", "packs", "rows", "success"];

  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args.join(" ")));
  const broken = t.mock.method(SalesTotal, "findAll", async () => {
    throw new Error("fallo simulado con dato filtrado@test.com");
  });

  const res = await as("orgA", "GET", path);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(Object.keys(res.body).sort(), keys);
  assert.equal(res.body.success, true);
  assert.equal(res.body.rows, null);
  assert.equal(res.body.lots.length, 1);
  const list = await as("orgA", "POST", `/api/purchases/event/${event.id}/list`, {});
  assert.equal(list.body.purchases.length, 1);
  assert.equal(list.body.purchases[0].Tickets.length, 2);
  const log = logged.join("\n");
  assert.match(log, /Error al leer los totalizadores/);
  assert.ok(log.includes(event.id));
  assert.ok(!log.includes("filtrado@test.com"), "el email no queda en el log");
  // El fallo no abre el acceso a nadie
  assert.equal((await as("orgB", "GET", path)).status, 403);

  broken.mock.restore();
  const ok = await as("orgA", "GET", path);
  assert.equal(salesStatsFromTotals(ok.body).totals.sold, 2);
  // Los datos internos de los lotes y del evento no salen en la respuesta
  assert.deepEqual(Object.keys(ok.body).sort(), keys);
  assert.doesNotMatch(JSON.stringify(ok.body), /afterPrevious|organizerId|paymentAccount/);
});

test("11. permisos: admin y organizador del evento ven lo mismo; el resto, nada", async () => {
  const eventA = await newEvent([["General A"]], { organizerId: users.orgA.id });
  const eventB = await newEvent([["General B", { price: 7777 }]], { organizerId: users.orgB.id });
  const orphan = await newEvent([["Libre"]]);
  await newPack(eventB, eventB.lots[0], 2, 10);
  await pay(eventA, { items: [item(eventA.lots[0], 2)] });
  await pay(eventB, { items: [item(eventB.lots[0], 1)] });
  await as("admin", "POST", `/api/courtesies/event/${eventA.id}`, {
    name: "Invitada", email: "invitada@test.com", quantity: 2,
  });
  // El staff asignado al evento escanea, pero no ve compradores ni estadísticas
  await StaffEvent.create({ userId: users.staff.id, eventId: eventA.id });

  const path = `/api/purchases/event/${eventA.id}/stats`;
  const admin = await as("admin", "GET", path);
  const owner = await as("orgA", "GET", path);
  assert.equal(admin.status, 200);
  assert.equal(owner.status, 200);
  const stats = salesStatsFromTotals(owner.body);
  assert.deepEqual(owner.body.rows, admin.body.rows);
  assert.deepEqual(stats, salesStatsFromTotals(admin.body));
  assert.equal(stats.totals.sold, 2);
  assert.equal(stats.totals.courtesies, 2);
  // Nada del otro evento se cuela
  assert.deepEqual(stats.lots.map((l) => l.lotId), [eventA.lots[0].id]);
  assert.deepEqual(stats.lots[0].breakdown, [{ kind: "single", tickets: 2, revenue: 2000 }]);

  // Son solo agregados: sin datos de compradores, códigos, tokens ni datos internos
  const raw = JSON.stringify(owner.body);
  const secrets = [
    ...(await Purchase.findAll({ where: { eventId: eventA.id } })).flatMap((p) => [
      p.id, p.buyerEmail, p.buyerName, p.accessToken, p.paymentGatewayId,
    ]),
    ...(await Ticket.findAll({ where: { eventId: eventA.id } })).map((t) => t.code),
    users.orgA.id,
    users.admin.id,
  ].filter(Boolean);
  for (const secret of secrets) assert.ok(!raw.includes(secret), `stats no debe incluir ${secret}`);
  assert.doesNotMatch(raw, /buyer|email|accessToken|code|organizerId|paymentAccount|userId/i);

  // Las cuatro rutas de compradores tienen los mismos permisos
  const routes = (eventId) => [
    ["GET", `/api/purchases/event/${eventId}`],
    ["GET", `/api/purchases/event/${eventId}/stats`],
    ["POST", `/api/purchases/event/${eventId}/list`],
    ["GET", `/api/purchases/event/${eventId}/export`],
  ];
  const denied = async (eventId, status, who, token) => {
    for (const [method, url] of routes(eventId)) {
      const res = await call(method, url, { token });
      const label = `${who}: ${method} ${url}`;
      assert.equal(res.status, status, label);
      assert.equal(res.body.success, false, label);
      assert.equal(res.body.rows, undefined, label);
      assert.equal(res.body.lots, undefined, label);
      assert.equal(res.body.purchases, undefined, label);
    }
  };
  await denied(eventA.id, 403, "organizador de otro evento", tokens.orgB);
  await denied(eventB.id, 403, "organizador A en B", tokens.orgA);
  await denied(orphan.id, 403, "evento sin organizador", tokens.orgA);
  await denied(eventA.id, 403, "staff asignado", tokens.staff);
  await denied(eventA.id, 401, "sin token");
  await denied(eventA.id, 401, "token inválido", "no-es-un-token");
  await denied(eventA.id, 401, "firma ajena", jwt.sign({ id: users.orgA.id, v: 0 }, "otra-clave"));
  const missing = crypto.randomUUID();
  await denied(missing, 404, "evento inexistente", tokens.admin);
  await denied(missing, 401, "inexistente sin token");

  // Al quitarle el evento, el organizador deja de verlo
  await eventA.update({ organizerId: users.orgB.id });
  await denied(eventA.id, 403, "ex organizador", tokens.orgA);
  assert.equal((await as("orgB", "GET", path)).status, 200);
});

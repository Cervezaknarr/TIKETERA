/**
 * SOLO PARA TESTS (PC.08): entorno común de los tests de «Compradores» (totalizadores, lista y
 * CSV). Hay que requerirlo antes que cualquier módulo de la aplicación: fija las variables de
 * entorno. DATABASE_URL se puede fijar antes (por defecto, SQLite en memoria).
 */
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || "sqlite::memory:";
process.env.JWT_SECRET = "test-secret";
process.env.NODE_ENV = "test";
process.env.RESEND_API_KEY = ""; // Email inactivo
process.env.PAYMENT_PROVIDER = "mock";
// Valores fijos para que no influya el .env local (dotenv no pisa lo ya definido)
process.env.MAX_TICKETS_PER_PURCHASE = "10";
process.env.MAX_PENDING_PER_EMAIL = "5";
process.env.MAX_PENDING_LOT_PERCENT = "100";
process.env.PAYMENT_WINDOW_MINUTES = "";
process.env.PURCHASE_HOLD_MINUTES = "";
process.env.RATE_LIMIT_CHECKOUT_MAX = "0";
process.env.RATE_LIMIT_WEBHOOK_MAX = "0";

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
const { rebuildEvent, COUNTERS } = require("../utils/salesTotals");
const { releaseExpiredPurchases } = require("../utils/purchases");
const { buildSalesStats } = require("../utils/salesStats");
const { withLots } = require("../utils/lots");
const { salesStatsFromTotals } = require("./frontendStats");

const users = {};
const tokens = {};
let server;
let baseUrl;
let n = 0;

const sign = (user) => jwt.sign({ id: user.id, v: user.tokenVersion }, process.env.JWT_SECRET);

const start = async () => {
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
};

const stop = async () => {
  server.closeAllConnections();
  server.close();
  await sequelize.close();
};

const request = (method, url, { token, body, headers = {}, signal } = {}) =>
  fetch(`${baseUrl}${url}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });

const call = async (method, url, options) => {
  const res = await request(method, url, options);
  return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
};
const as = (who, method, url, body) => call(method, url, { token: tokens[who], body });

const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body;
};

/** Evento creado directo en la base. `defs`: [nombre, opciones del lote] */
const newEvent = async (defs = [["General"]], extra = {}) => {
  const event = await Event.create({
    title: `Evento ${++n}`, description: "Prueba", date: new Date(Date.now() + 86400000),
    location: "Salón", userId: users.admin.id, status: "published", ...extra,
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
  await StaffEvent.create({ userId: users.staff.id, eventId: event.id });
  return event;
};

const newPack = async (event, lot, quantity, discountPercent) =>
  ok(
    await as("admin", "POST", `/api/events/${event.id}/packs`, { lotId: lot.id, quantity, discountPercent }),
    201
  ).pack;

const item = (lot, quantity) => ({ lotId: lot.id, quantity });

const checkoutRequest = (event, body) =>
  call("POST", "/api/purchases/checkout", {
    body: { eventId: event.id, buyerName: "Ana Compradora", buyerEmail: `comprador${++n}@test.com`, ...body },
  });
const checkout = async (event, body) => ok(await checkoutRequest(event, body), 201).purchase;

const hookRequest = (purchase, status) =>
  call("POST", "/api/purchases/webhook", {
    body: { paymentGatewayId: purchase.paymentGatewayId, status },
  });
const hook = async (purchase, status) => ok(await hookRequest(purchase, status));

const pay = async (event, body) => {
  const purchase = await checkout(event, body);
  await hook(purchase, "approved");
  return purchase;
};

/** Vencer compras y correr el barrido real. Devuelve cuántas liberó */
const expire = async (...purchases) => {
  await Purchase.update(
    { createdAt: new Date(Date.now() - 24 * 60 * 60 * 1000) },
    { where: { id: purchases.map((p) => p.id) } }
  );
  return releaseExpiredPurchases();
};

const voidRequest = (event, purchase, who = "admin") =>
  as(who, "POST", `/api/purchases/event/${event.id}/${purchase.id}/void`, { reason: "Devolución de prueba" });

const courtesy = async (event, quantity) =>
  ok(
    await as("admin", "POST", `/api/courtesies/event/${event.id}`, {
      name: "Invitada", email: "invitada@test.com", quantity,
    }),
    201
  ).courtesy;
const voidCourtesyRequest = (event, c) => as("admin", "POST", `/api/courtesies/event/${event.id}/${c.id}/void`);

const scanOf = (code, extra = {}) => ({
  id: crypto.randomUUID(), code, scannedAt: new Date().toISOString(), ...extra,
});
const syncRequest = (event, scans, deviceId = "puerta-1") =>
  as("staff", "POST", `/api/checkin/events/${event.id}/sync`, { deviceId, scans });
const sync = async (event, scans, deviceId) =>
  ok(await syncRequest(event, scans, deviceId)).results.map((r) => r.result);
const scan = async (event, code, deviceId) => (await sync(event, [scanOf(code)], deviceId))[0];

const codesOf = async (purchase, where = {}) =>
  (await Ticket.findAll({ where: { purchaseId: purchase.id, ...where }, order: [["code", "ASC"]] })).map(
    (t) => t.code
  );

/** Todas las filas guardadas del evento, con `version` (sirve para ver que no hubo escrituras) */
const snapshot = async (event) =>
  (await SalesTotal.findAll({ where: { eventId: event.id }, order: [["bucket", "ASC"]] })).map((row) => ({
    bucket: row.bucket,
    kind: row.kind,
    version: Number(row.version),
    lastSaleAt: row.lastSaleAt ? new Date(row.lastSaleAt).toISOString() : null,
    ...Object.fromEntries(COUNTERS.map((c) => [c, Number(row[c])])),
  }));
const rowsByBucket = async (event) =>
  Object.fromEntries((await snapshot(event)).map((row) => [row.bucket, row]));
const header = async (event) => (await rowsByBucket(event)).event;

/** Solo los contadores distintos de 0 de una fila */
const nonZero = (row) =>
  Object.fromEntries(COUNTERS.filter((c) => row && row[c] !== 0).map((c) => [c, row[c]]));

/** Oráculo: lo mismo calculado leyendo todas las compras (como antes de los totalizadores) */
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

// `lastSaleAt` de cada cubeta de línea, calculado acá: compra más reciente (de cualquier estado)
const expectedLastSale = async (event) => {
  const purchases = await Purchase.findAll({
    where: { eventId: event.id, courtesy: false },
    include: [{ model: PurchaseItem, as: "items" }],
  });
  const dates = new Map();
  for (const p of purchases) {
    const lines = p.items.length ? p.items : p.lotId ? [p] : [];
    for (const line of lines) {
      const size = line.packSize || 0;
      const discount = size ? Math.round(Number(line.discountPercent) * 100) : 0;
      const bucket = `line:${line.lotId}:${size}:${discount}:${line.lotName || ""}`;
      const at = p.createdAt.toISOString();
      if (!dates.has(bucket) || dates.get(bucket) < at) dates.set(bucket, at);
    }
  }
  return dates;
};

/**
 * Frescura: las filas guardadas son iguales a la reconstrucción desde las compras y, vistas por
 * el front, a `buildSalesStats` sobre todas las compras. `dates: false` cuando el test cambió
 * `createdAt` a mano después de registrar la compra
 */
const assertFresh = async (event, label = "", { dates = true } = {}) => {
  const { differences } = await rebuildEvent(event.id);
  assert.deepEqual(differences, [], `${label}: incremental = reconstrucción`);
  const body = ok(await as("admin", "GET", `/api/purchases/event/${event.id}/stats`));
  const stats = salesStatsFromTotals(body);
  assert.deepStrictEqual(stats, await statsFromPurchases(event), `${label}: /stats = buildSalesStats`);
  if (dates) {
    const expected = await expectedLastSale(event);
    for (const row of await snapshot(event)) {
      if (row.kind !== "line") continue;
      assert.equal(row.lastSaleAt, expected.get(row.bucket) || null, `${label}: lastSaleAt de ${row.bucket}`);
    }
  }
  return stats;
};

module.exports = {
  app, sequelize, users, tokens, sign, start, stop,
  baseUrl: () => baseUrl,
  request, call, as, ok,
  newEvent, newPack, item,
  checkoutRequest, checkout, hookRequest, hook, pay, expire,
  voidRequest, courtesy, voidCourtesyRequest,
  scanOf, syncRequest, sync, scan, codesOf,
  snapshot, rowsByBucket, header, nonZero,
  statsFromPurchases, assertFresh,
};

// Estacionamiento (PLAN.md > EC): lotes, compra, emisión, escáner, permisos y Compradores.
// SQLite en memoria y pasarela mock. NO prueba concurrencia real (eso es Postgres, EC.12)
const h = require("../testHelpers/buyersHarness");
process.env.MAX_PARKING_PER_PURCHASE = "3";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

const Event = require("../models/Event");
const Lot = require("../models/Lot");
const Purchase = require("../models/Purchase");
const PurchaseItem = require("../models/PurchaseItem");
const Ticket = require("../models/Ticket");
const Scan = require("../models/Scan");
const ParkingPass = require("../models/ParkingPass");
const ParkingScan = require("../models/ParkingScan");
const StaffEvent = require("../models/StaffEvent");
const AuditLog = require("../models/AuditLog");
const User = require("../models/User");
const { initSalesTotals, rebuildEvent } = require("../utils/salesTotals");
const { normalizePlate, parseHolderName, doorPriceNotice } = require("../utils/parking");

const { as, ok, call, item, checkoutRequest, checkout, hook, pay, expire, header, rowsByBucket } = h;

before(h.start);
after(h.stop);

let people = 0;
const car = (lot, extra = {}) => ({
  lotId: lot.id,
  holderName: "Ana Pérez",
  plate: `AB${String(100 + ++people)}CD`,
  ...extra,
});

const fixture = async (options = {}) => {
  const event = await h.newEvent(
    [
      ["General", { price: 1000 }],
      ["Playa", { price: 5000, kind: "parking", quantity: options.parking ?? 20 }],
    ],
    { organizerId: h.users.orgA.id, parkingDoorPrice: 20000 }
  );
  const [general, playa] = event.lots;
  return { event, general, playa };
};

const passesOf = (purchase) =>
  ParkingPass.findAll({ where: { purchaseId: purchase.id }, order: [["plate", "ASC"]] });
const left = async (lot) => (await Lot.findByPk(lot.id)).ticketsAvailable;
const fresh = async (event, label) =>
  assert.deepEqual((await rebuildEvent(event.id)).differences, [], `${label}: totales al día`);

const parkingSync = (event, code, who = "admin", extra = {}) =>
  as(who, "POST", `/api/checkin/events/${event.id}/parking/sync`, {
    deviceId: "playa-1",
    scans: [h.scanOf(code, extra)],
  });
const park = async (event, code, who) => ok(await parkingSync(event, code, who)).results[0];
const doorSync = async (event, code) =>
  ok(await h.syncRequest(event, [h.scanOf(code)])).results[0];

test("patente, nombre y leyenda", () => {
  assert.equal(normalizePlate(" ab 123-cd "), "AB123CD");
  assert.equal(normalizePlate("a.bc 123"), "ABC123");
  for (const bad of ["", "AB1", "ABCDEFGHIJK", "AB123Ñ", "AB_123", null, 12345]) {
    assert.equal(normalizePlate(bad), null, String(bad));
  }
  assert.equal(parseHolderName("  Ana   María  Pérez "), "Ana María Pérez");
  for (const bad of ["Ana", "   ", `${"a".repeat(60)} ${"b".repeat(60)}`, null]) {
    assert.equal(parseHolderName(bad), null);
  }
  assert.match(doorPriceNotice("20000.00"), /\$20\.000, sujeto a disponibilidad/);
  assert.equal(doorPriceNotice(null), "");
});

test("lotes: el estacionamiento no tiene tandas ni cuenta como cupo del evento", async () => {
  const res = await as("admin", "POST", "/api/events", {
    title: "Con playa", description: "x", date: new Date(Date.now() + 86400000), location: "Salón",
    status: "published", parkingDoorPrice: 20000,
    lots: [
      { name: "General 1", price: 1000, quantity: 10 },
      { name: "Playa", price: 5000, quantity: 5, kind: "parking", afterPrevious: true },
      { name: "General 2", price: 2000, quantity: 10, afterPrevious: true },
      { name: "Playa 2", price: 6000, quantity: 5, kind: "parking", afterPrevious: true },
    ],
  });
  const { event } = ok(res, 201);
  const publicEvent = async () => ok(await call("GET", `/api/events/${event.id}`)).event;
  const byName = (e) => Object.fromEntries(e.lots.map((l) => [l.name, l]));

  let shown = await publicEvent();
  let lots = byName(shown);
  assert.equal(shown.parkingDoorPrice, 20000);
  assert.equal(shown.ticketsAvailable, 20, "sin contar estacionamiento");
  assert.deepEqual(
    [lots.Playa.locked, lots["Playa 2"].locked, lots["General 2"].locked],
    [false, false, true],
    "el estacionamiento no corta la cadena ni se bloquea"
  );
  assert.equal((await Lot.findByPk(lots.Playa.id)).afterPrevious, false);

  // Entradas agotadas: el evento figura agotado aunque haya estacionamiento
  await Lot.update({ ticketsAvailable: 0 }, { where: { eventId: event.id, kind: "ticket" } });
  shown = await publicEvent();
  assert.equal(shown.ticketsAvailable, 0);

  const url = `/api/events/${event.id}/lots/${lots.Playa.id}`;
  assert.equal((await as("admin", "PUT", url, { kind: "ticket" })).status, 400);
  ok(await as("admin", "PUT", url, { afterPrevious: true, price: 5500 }));
  assert.equal((await Lot.findByPk(lots.Playa.id)).afterPrevious, false);
  assert.equal(
    (await as("admin", "POST", `/api/events/${event.id}/lots`, { name: "Otro", price: 1, quantity: 1, kind: "moto" })).status,
    400
  );
  assert.equal(
    (await as("admin", "POST", `/api/events/${event.id}/packs`, { lotId: lots.Playa.id, quantity: 2, discountPercent: 10 })).status,
    400
  );

  // Siempre queda un lote de entradas
  ok(await as("admin", "DELETE", `/api/events/${event.id}/lots/${lots["General 2"].id}`));
  assert.equal((await as("admin", "DELETE", `/api/events/${event.id}/lots/${lots["General 1"].id}`)).status, 400);
  ok(await as("admin", "DELETE", `/api/events/${event.id}/lots/${lots["Playa 2"].id}`));
  const onlyParking = await as("admin", "POST", "/api/events", {
    title: "Solo playa", description: "x", date: new Date(Date.now() + 86400000), location: "Salón",
    lots: [{ name: "Playa", price: 1, quantity: 1, kind: "parking" }],
  });
  assert.equal(onlyParking.status, 400);
});

test("precio en puerta: lo cambia el admin o el organizador de ese evento", async () => {
  const { event } = await fixture();
  const url = `/api/organizer/events/${event.id}/parking-price`;
  assert.equal(ok(await as("orgA", "PUT", url, { parkingDoorPrice: 25000 })).parkingDoorPrice, 25000);
  assert.equal((await as("orgB", "PUT", url, { parkingDoorPrice: 1 })).status, 403);
  assert.equal((await as("staff", "PUT", url, { parkingDoorPrice: 1 })).status, 403);
  for (const bad of [0, -5, "abc", true, {}, undefined]) {
    assert.equal((await as("orgA", "PUT", url, { parkingDoorPrice: bad })).status, 400, String(bad));
  }
  assert.equal(Number((await Event.findByPk(event.id)).parkingDoorPrice), 25000);
  assert.equal(ok(await as("admin", "PUT", url, { parkingDoorPrice: null })).parkingDoorPrice, null);
  assert.equal(await AuditLog.count({ where: { action: "EVENT_PARKING_PRICE", eventId: event.id } }), 2);
  assert.equal((await as("admin", "PUT", `/api/events/${event.id}`, { parkingDoorPrice: -1 })).status, 400);
});

test("checkout: validaciones y tope propio", async () => {
  const { event, general, playa } = await fixture();
  const bad = async (body, text) => {
    const res = await checkoutRequest(event, body);
    assert.equal(res.status, 400, JSON.stringify(res.body));
    if (text) assert.match(res.body.message, text);
  };
  await bad({ parking: [car(playa, { holderName: "Ana" })] }, /nombre y apellido/);
  await bad({ parking: [car(playa, { plate: "" })] }, /patente/);
  await bad({ parking: [car(playa, { lotId: undefined })] });
  await bad({ parking: "x" });
  await bad({ parking: [null] });
  await bad({ parking: [car(general)] }, /no pertenece/);
  await bad({ items: [item(playa, 1)] }, /patente/);
  await bad({ parking: [car(playa), car(playa), car(playa), car(playa)] }, /hasta 3/);
  await bad({ items: [item(general, 11)], parking: [car(playa)] });
  assert.equal(await Purchase.count({ where: { eventId: event.id } }), 0);
  assert.equal(await ParkingPass.count({ where: { eventId: event.id } }), 0);

  // 10 entradas y 3 estacionamientos: cada uno con su tope
  const purchase = await checkout(event, {
    items: [item(general, 10)],
    parking: [car(playa), car(playa), car(playa)],
  });
  assert.equal(purchase.quantity, 10);
  assert.equal(purchase.totalPrice, 25000);
  assert.equal(await left(playa), 17);
  // Con una sola clase de entrada se puede no indicar el lote, aunque haya estacionamiento
  ok(await checkoutRequest(event, { quantity: 1 }), 201);
});

test("compra solo de estacionamiento: no crea entradas y se activa al pagar", async () => {
  const { event, playa } = await fixture();
  const purchase = await checkout(event, { parking: [car(playa, { plate: "zz 111 aa" })] });
  assert.equal(purchase.quantity, 0);
  let [pass] = await passesOf(purchase);
  assert.deepEqual([pass.status, pass.plate, pass.lotName], ["pending", "ZZ111AA", "Playa"]);
  assert.equal((await PurchaseItem.findOne({ where: { purchaseId: purchase.id } })).kind, "parking");
  await fresh(event, "en pago");

  const mine = () => call("GET", `/api/purchases/tickets/${purchase.accessToken}`);
  assert.deepEqual(ok(await mine()).parking, [], "pendiente no se muestra");
  assert.equal((await park(event, pass.code)).result, "invalid");
  assert.equal((await park(event, pass.code)).pass, null);

  await hook(purchase, "approved");
  await hook(purchase, "approved");
  assert.equal(await Ticket.count({ where: { purchaseId: purchase.id } }), 0);
  [pass] = await passesOf(purchase);
  assert.equal(pass.status, "valid");
  const body = ok(await mine());
  assert.deepEqual(body.tickets, []);
  assert.equal(body.parking.length, 1);
  assert.match(body.parking[0].qr, /^data:image\/png/);
  assert.equal(body.parking[0].plate, "ZZ111AA");
  assert.equal(body.event.parkingDoorPrice, 20000);
  assert.equal(body.purchase.items[0].kind, "parking");
  assert.equal(await left(playa), 19);
  assert.equal((await header(event)).revenueCents, 500000);
  assert.equal((await header(event)).admittableTickets, 0);
  await fresh(event, "pagada");
});

test("vencimiento, pago rechazado y aprobación tardía", async () => {
  const { event, playa } = await fixture({ parking: 1 });
  const first = await checkout(event, { parking: [car(playa)] });
  await expire(first);
  assert.equal(await left(playa), 1);
  assert.equal((await passesOf(first))[0].status, "pending");
  await hook(first, "approved");
  assert.equal((await passesOf(first))[0].status, "valid");
  assert.equal(await left(playa), 0);
  await fresh(event, "tardía");

  await Lot.update({ ticketsAvailable: 1, quantity: 2 }, { where: { id: playa.id } });
  const second = await checkout(event, { parking: [car(playa)] });
  await hook(second, "rejected");
  assert.equal(await left(playa), 1);
  const third = await checkout(event, { parking: [car(playa)] });
  await hook(third, "approved");
  await hook(second, "approved"); // llega sin cupo
  assert.equal((await passesOf(second))[0].status, "pending");
  assert.equal(await left(playa), 0);
  await fresh(event, "sin cupo");
});

test("escáner: cada zona con su código, un solo ingreso y el modo equivocado no consume", async () => {
  const { event, general, playa } = await fixture();
  const purchase = await pay(event, { items: [item(general, 1)], parking: [car(playa)] });
  const [pass] = await passesOf(purchase);
  const [code] = await h.codesOf(purchase);
  assert.equal(await Ticket.count({ where: { purchaseId: purchase.id } }), 1);

  // En la puerta: no entra y no se consume
  const wrongDoor = h.scanOf(pass.code);
  for (let i = 0; i < 2; i++) {
    const res = ok(await h.syncRequest(event, [wrongDoor])).results[0];
    assert.deepEqual([res.result, res.reason, res.ticket], ["invalid", "parking_pass", null]);
  }
  assert.equal((await pass.reload()).status, "valid");
  const fullSync = ok(await h.syncRequest(event, []));
  assert.ok(!JSON.stringify(fullSync).includes(pass.plate), "la puerta no recibe estacionamientos");

  const wrongParking = await park(event, code);
  assert.deepEqual([wrongParking.result, wrongParking.reason, wrongParking.pass], ["invalid", "ticket", null]);
  assert.equal((await Ticket.findOne({ where: { code } })).status, "valid");
  assert.equal((await park(event, "00000-00000")).result, "invalid");

  const scan = h.scanOf(pass.code.toLowerCase().replace("-", " "));
  const send = async () =>
    ok(await as("admin", "POST", `/api/checkin/events/${event.id}/parking/sync`, { deviceId: "p", scans: [scan] }))
      .results[0];
  const first = await send();
  assert.equal(first.result, "admitted");
  assert.deepEqual([first.pass.holderName, first.pass.plate], ["Ana Pérez", pass.plate]);
  assert.equal((await send()).result, "admitted", "el reenvío repite el resultado");
  assert.equal((await park(event, pass.code)).result, "duplicate");

  const rows = await rowsByBucket(event);
  assert.equal(rows[`admit:${playa.id}`].admittedTickets, 1);
  assert.equal(rows.event.admittedTickets, 0, "un vehículo no es un ingreso de persona");
  await fresh(event, "ingreso de vehículo");
  assert.equal((await doorSync(event, code)).result, "admitted");
  assert.equal((await header(event)).admittedTickets, 1);
  await fresh(event, "ingreso de persona");

  const stats = ok(await as("admin", "GET", `/api/checkin/events/${event.id}/parking/stats`)).stats;
  assert.deepEqual([stats.total, stats.admitted, stats.pending, stats.rejectedScans], [1, 1, 0, 3]);
  const door = ok(await as("admin", "GET", `/api/checkin/events/${event.id}/stats`)).stats;
  assert.deepEqual([door.total, door.admitted], [1, 1]);
  assert.equal(await Scan.count({ where: { eventId: event.id } }), 2);
  const audits = await AuditLog.findAll({ where: { eventId: event.id } });
  assert.ok(!JSON.stringify(audits.map((a) => a.details)).includes(pass.plate));
});

test("permisos del escáner según el acceso asignado", async () => {
  const { event } = await fixture();
  const base = `/api/checkin/events/${event.id}`;
  const attempts = async (who) => ({
    door: (await as(who, "POST", `${base}/sync`, { deviceId: "d", scans: [] })).status,
    doorStats: (await as(who, "GET", `${base}/stats`)).status,
    parking: (await as(who, "POST", `${base}/parking/sync`, { deviceId: "d", scans: [] })).status,
    parkingStats: (await as(who, "GET", `${base}/parking/stats`)).status,
    search: (await as(who, "POST", `${base}/parking/search`, { q: "perez" })).status,
  });
  const only = (door, parking) => ({
    door, doorStats: door, parking, parkingStats: parking, search: parking,
  });
  const setAccess = (access) =>
    StaffEvent.update({ access }, { where: { userId: h.users.staff.id, eventId: event.id } });
  const mine = async () =>
    ok(await as("staff", "GET", "/api/checkin/my-events")).events.find((e) => e.id === event.id).access;

  assert.deepEqual(await attempts("staff"), only(200, 403), "por defecto, solo puerta");
  assert.deepEqual(await mine(), { door: true, parking: false });
  await setAccess("parking");
  assert.deepEqual(await attempts("staff"), only(403, 200));
  assert.deepEqual(await mine(), { door: false, parking: true });
  await setAccess("both");
  assert.deepEqual(await attempts("staff"), only(200, 200));
  assert.deepEqual(await attempts("admin"), only(200, 200));
  assert.deepEqual(await attempts("orgA"), only(200, 200));
  assert.deepEqual(await attempts("orgB"), only(403, 403));
  await StaffEvent.destroy({ where: { userId: h.users.staff.id, eventId: event.id } });
  assert.deepEqual(await attempts("staff"), only(403, 403));
  assert.equal((await call("POST", `${base}/parking/search`, { body: { q: "perez" } })).status, 401);
});

test("asignar el acceso al staff: admin y organizador", async () => {
  const { event } = await fixture();
  const other = (await fixture()).event;
  const accessOf = async (id) =>
    Object.fromEntries((await StaffEvent.findAll({ where: { userId: id } })).map((r) => [r.eventId, r.access]));

  const created = ok(
    await as("admin", "POST", "/api/users", {
      name: "Playero", email: "playero@test.com", password: "secret123",
      eventIds: [event.id, other.id], eventAccess: { [event.id]: "parking" },
    }),
    201
  ).user;
  assert.deepEqual(created.eventAccess, { [event.id]: "parking", [other.id]: "door" });
  const url = `/api/users/${created.id}`;
  // Cambiar solo los eventos conserva el acceso; cambiar solo el acceso conserva los eventos
  ok(await as("admin", "PUT", url, { eventIds: [event.id] }));
  assert.deepEqual(await accessOf(created.id), { [event.id]: "parking" });
  ok(await as("admin", "PUT", url, { eventAccess: { [event.id]: "both" } }));
  assert.deepEqual(await accessOf(created.id), { [event.id]: "both" });
  for (const bad of [{ [event.id]: "todo" }, { [other.id]: "both" }, ["both"], "both"]) {
    assert.equal((await as("admin", "PUT", url, { eventAccess: bad })).status, 400, JSON.stringify(bad));
  }
  assert.deepEqual(await accessOf(created.id), { [event.id]: "both" });

  const base = `/api/organizer/events/${event.id}/staff`;
  const staff = ok(
    await as("orgA", "POST", base, {
      name: "Org playa", email: "orgplaya@test.com", password: "secret123",
      eventAccess: { [event.id]: "parking" },
    }),
    201
  ).user;
  assert.deepEqual(staff.eventAccess, { [event.id]: "parking" });
  ok(await as("orgA", "PUT", `${base}/${staff.id}`, { eventAccess: { [event.id]: "door" } }));
  assert.deepEqual(await accessOf(staff.id), { [event.id]: "door" });
  const listed = ok(await as("orgA", "GET", base)).users.find((u) => u.id === staff.id);
  assert.deepEqual(listed.eventAccess, { [event.id]: "door" });
  assert.equal((await as("orgB", "PUT", `${base}/${staff.id}`, { eventAccess: { [event.id]: "both" } })).status, 403);

  const foreign = await h.newEvent([["General"]], { organizerId: h.users.orgB.id });
  const res = await as("orgA", "POST", base, {
    name: "Colado", email: "colado@test.com", password: "secret123",
    eventAccess: { [foreign.id]: "both" },
  });
  assert.equal(res.status, 400);
  assert.equal(await User.count({ where: { email: "colado@test.com" } }), 0);
});

test("búsqueda del estacionamiento: por apellido o patente, sin pendientes ni datos de la compra", async () => {
  const { event, playa } = await fixture();
  await pay(event, {
    parking: [car(playa, { holderName: "Juan Álvarez", plate: "AA 111 BB" }), car(playa, { holderName: "Eva Sosa", plate: "CC222DD" })],
  });
  await checkout(event, { parking: [car(playa, { holderName: "Pablo Álvarez", plate: "EE333FF" })] });
  const search = async (q) =>
    ok(await as("admin", "POST", `/api/checkin/events/${event.id}/parking/search`, { q })).passes;

  for (const q of ["álvarez", "ÁLVAREZ", "aa111bb", "aa 111", "111-bb"]) {
    assert.deepEqual((await search(q)).map((p) => p.holderName), ["Juan Álvarez"], q);
  }
  const [found] = await search("sosa");
  assert.deepEqual(Object.keys(found).sort(), ["code", "holderName", "lotName", "plate", "status", "usedAt"]);
  assert.deepEqual(await search("%%%"), []);
  for (const q of ["ab", "", "   ", 123, "a".repeat(101)]) {
    const res = await as("admin", "POST", `/api/checkin/events/${event.id}/parking/search`, { q });
    assert.equal(res.status, 400, String(q));
  }
});

test("anulación: los estacionamientos dejan de servir; los usados no se tocan", async () => {
  const { event, general, playa } = await fixture();
  const purchase = await pay(event, { items: [item(general, 1)], parking: [car(playa), car(playa)] });
  const [used, unused] = await passesOf(purchase);
  assert.equal((await park(event, used.code)).result, "admitted");

  const res = ok(await h.voidRequest(event, purchase));
  assert.match(res.message, /1 entrada\(s\).*1 estacionamiento\(s\).*1 vehículo\(s\) ya habían ingresado/);
  assert.deepEqual([(await used.reload()).status, (await unused.reload()).status], ["used", "void"]);
  assert.equal((await park(event, unused.code)).result, "void");
  const rows = await rowsByBucket(event);
  assert.equal(rows[`admit:${playa.id}`].admittedTickets, 0);
  assert.equal(rows.event.revenueCents, 0);
  await fresh(event, "anulada");

  const refunded = await pay(event, { parking: [car(playa)] });
  await hook(refunded, "refunded");
  assert.equal((await passesOf(refunded))[0].status, "void");
  await fresh(event, "devuelta");
});

test("Compradores: lista, búsqueda, CSV, corrección de datos y totales al arrancar", async () => {
  const { event, general, playa } = await fixture();
  const purchase = await pay(event, {
    items: [item(general, 1)],
    parking: [car(playa, { holderName: "Mora Quiroga", plate: "QQ999QQ" })],
  });
  await checkout(event, { parking: [car(playa, { plate: "PE000ND" })] });
  const base = `/api/purchases/event/${event.id}`;

  const list = async (q) => ok(await as("orgA", "POST", `${base}/list`, { q }));
  const found = await list("qq 999-qq");
  assert.equal(found.total, 1);
  assert.equal(found.purchases[0].parkingPasses[0].holderName, "Mora Quiroga");
  assert.equal(found.purchases[0].items.filter((i) => i.kind === "parking").length, 1);
  assert.equal((await list("quiroga")).total, 1);
  assert.equal((await list("")).total, 2);

  const stats = ok(await as("orgA", "GET", `${base}/stats`));
  assert.equal(stats.lots.find((l) => l.id === playa.id).kind, "parking");

  const csv = await (await h.request("GET", `${base}/export`, { token: h.tokens.orgA })).text();
  const lines = csv.split("\r\n");
  assert.match(lines[0], /"Tipo";"Titular";"Patente"$/);
  assert.equal(lines.length, 3, "una entrada y un estacionamiento pago; el pendiente no va");
  assert.match(csv, /"Estacionamiento";"Mora Quiroga";"QQ999QQ"/);

  const [pass] = await passesOf(purchase);
  const url = `${base}/parking/${pass.id}`;
  assert.equal((await as("orgB", "PUT", url, { plate: "AA000AA" })).status, 403);
  assert.equal((await as("staff", "PUT", url, { plate: "AA000AA" })).status, 403);
  assert.equal((await as("orgA", "PUT", url, { plate: "x" })).status, 400);
  assert.equal((await as("orgA", "PUT", url, {})).status, 400);
  const other = (await fixture()).event;
  assert.equal(
    (await as("admin", "PUT", `/api/purchases/event/${other.id}/parking/${pass.id}`, { plate: "AA000AA" })).status,
    404
  );
  const updated = ok(await as("orgA", "PUT", url, { plate: "rr 888 rr", holderName: "Otro Conductor" })).pass;
  assert.deepEqual([updated.plate, updated.holderName], ["RR888RR", "Otro Conductor"]);
  const log = await AuditLog.findOne({ where: { action: "PARKING_PASS_UPDATE", entityId: pass.id } });
  assert.ok(!JSON.stringify(log.details).includes("RR888RR"));
  assert.equal(await initSalesTotals(), 0, "corregir no deja el evento desactualizado");
  assert.equal((await park(event, pass.code)).result, "admitted");
  assert.equal((await as("orgA", "PUT", url, { plate: "AA000AA" })).status, 400);
  assert.equal(await initSalesTotals(), 0);

  // Una escritura sin totalizar sobre un pase la detecta el arranque
  await new Promise((resolve) => setTimeout(resolve, 20));
  await ParkingPass.update({ status: "valid" }, { where: { id: pass.id } });
  assert.equal(await initSalesTotals(), 1);
  await fresh(event, "reparado");
});

test("lista y CSV por filtro: estado, tipo y búsqueda, todas las filas de lo que se ve", async () => {
  const { event, general, playa } = await fixture();
  await pay(event, { items: [item(general, 2)] });
  await pay(event, { parking: [car(playa, { holderName: "Solo Auto", plate: "SO100LO" })] });
  await pay(event, { items: [item(general, 1)], parking: [car(playa, { plate: "MI200XT" })] });
  await checkout(event, { items: [item(general, 1)], parking: [car(playa, { plate: "PE300ND" })] });
  const base = `/api/purchases/event/${event.id}`;

  const list = async (body) => ok(await as("orgA", "POST", `${base}/list`, body)).total;
  assert.deepEqual(
    [await list({}), await list({ type: "tickets" }), await list({ type: "parking" })],
    [4, 3, 3]
  );
  assert.equal(await list({ type: "parking", status: "completed" }), 2);
  assert.equal((await as("orgA", "POST", `${base}/list`, { type: "motos" })).status, 400);

  const download = async (body, who = "orgA") => {
    const res = await h.request("POST", `${base}/export`, { token: h.tokens[who], body });
    const text = await res.text();
    return { res, rows: text.split("\r\n").slice(1), text };
  };
  // Columnas: código(0), lote(1), estado(2), ..., tipo(8), titular(9), patente(10)
  const cols = (row) => row.split(";").map((c) => c.slice(1, -1));
  const shape = (rows) => rows.map((r) => [cols(r)[8], cols(r)[2], cols(r)[10]].join("|")).sort();

  const paidParking = await download({ status: "completed", type: "parking" });
  assert.deepEqual(shape(paidParking.rows), ["Estacionamiento|Válida|MI200XT", "Estacionamiento|Válida|SO100LO"]);
  assert.match(paidParking.res.headers.get("content-disposition"), /-pagadas-estacionamiento\.csv"$/);
  assert.equal(paidParking.res.headers.get("cache-control"), "no-store");

  const paidTickets = await download({ status: "completed", type: "tickets" });
  assert.deepEqual(shape(paidTickets.rows), Array(3).fill("Entrada|Válida|"));

  const pending = await download({ status: "pending" });
  assert.deepEqual(shape(pending.rows), ["Entrada|Sin emitir|", "Estacionamiento|Sin pagar|PE300ND"]);
  for (const row of pending.rows) assert.equal(cols(row)[0], "", "sin pagar no sale ningún código");
  assert.deepEqual(shape((await download({ status: "pending", type: "parking" })).rows), [
    "Estacionamiento|Sin pagar|PE300ND",
  ]);

  const searched = await download({ status: "all", q: "so 100-lo" });
  assert.deepEqual(shape(searched.rows), ["Estacionamiento|Válida|SO100LO"]);
  assert.equal((await download({ status: "refunded" })).rows.length, 0);
  assert.equal((await download({ status: "all" })).rows.length, 7);

  assert.equal((await download({ status: "otro" })).res.status, 400);
  assert.equal((await download({ type: "motos" })).res.status, 400);
  assert.equal((await download({}, "orgB")).res.status, 403);
  assert.equal((await download({}, "staff")).res.status, 403);

  const logs = await AuditLog.findAll({ where: { action: "PURCHASES_EXPORT", eventId: event.id } });
  const found = logs.map((l) => l.details).find((d) => d.search);
  assert.deepEqual(found, { rows: 1, status: "all", type: "all", search: true });
  assert.ok(!JSON.stringify(logs.map((l) => l.details)).toLowerCase().includes("so 100"));
});

test("borrar: un lote de estacionamiento vendido en un carrito no se borra", async () => {
  const { event, general, playa } = await fixture();
  await pay(event, { items: [item(general, 1)], parking: [car(playa)] });
  assert.equal((await as("admin", "DELETE", `/api/events/${event.id}/lots/${playa.id}`)).status, 400);
  const empty = (await fixture()).event;
  await park(empty, "00000-00000");
  ok(await as("admin", "DELETE", `/api/events/${empty.id}`));
  assert.equal(await ParkingScan.count({ where: { eventId: empty.id } }), 0);
});

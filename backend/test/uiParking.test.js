// Estacionamiento en el frontend (PLAN.md > EC-5): leyenda igual a la del servidor, totales
// separados en Compradores y controles presentes en cada pantalla. Sin navegador
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { test } = require("node:test");
const assert = require("node:assert/strict");

const { NOT_INCLUDED, doorPriceNotice } = require("../utils/parking");
const { salesStatsFromTotals } = require("../testHelpers/frontendStats");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", "..", "frontend", file), "utf8");

const common = () => {
  const ctx = {
    document: { getElementById: () => null, querySelectorAll: () => [] },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { origin: "http://localhost" },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(read("common.js"), ctx);
  return (code) => vm.runInContext(code, ctx);
};

test("la leyenda del estacionamiento es la misma que arma el servidor", () => {
  const run = common();
  assert.equal(run("PARKING_NOT_INCLUDED"), NOT_INCLUDED);
  for (const price of [null, 0, 20000, 1234.5]) {
    assert.equal(run(`doorPriceNotice(${price})`), doorPriceNotice(price), String(price));
  }
});

const line = (lotId, soldTickets, soldCents, extra = {}) => ({
  kind: "line", lotId, lotName: lotId, packSize: null, discountPercent: null,
  soldTickets, soldCents, pendingTickets: 0, refundedTickets: 0, ...extra,
});
const lot = (id, kind, ticketsAvailable) => ({
  id, name: id, kind, position: 0, quantity: 10, ticketsAvailable, locked: false,
});

test("Compradores: el estacionamiento va aparte y solo suma a lo recaudado", () => {
  const stats = salesStatsFromTotals({
    rows: [
      { kind: "event", revenueCents: 800000, admittedTickets: 1, admittableTickets: 3 },
      line("General", 3, 300000, { pendingTickets: 1 }),
      line("Playa", 2, 500000, { pendingTickets: 4 }),
      { kind: "admit", lotId: "Playa", admittedTickets: 2 },
    ],
    lots: [lot("General", "ticket", 6), lot("Playa", "parking", 4)],
  });
  assert.deepEqual(stats.totals, {
    sold: 3, revenue: 8000, courtesies: 0, admitted: 1, admittable: 3, available: 6, pending: 1,
  });
  assert.deepEqual(stats.lots.map((l) => l.lotId), ["General"]);
  const [playa] = stats.parking;
  assert.deepEqual(
    [playa.sold, playa.revenue, playa.admitted, playa.available, playa.pending],
    [2, 5000, 2, 4, 4]
  );
});

test("Compradores sin estacionamiento: no cambia la forma de las estadísticas", () => {
  const stats = salesStatsFromTotals({ rows: [], lots: [lot("General", "ticket", 10)] });
  assert.ok(!("parking" in stats));
});

test("cada pantalla tiene sus controles de estacionamiento", () => {
  const site = read("index.html");
  for (const text of ["parkingNoticeHtml", "vehicleFields", "ESTACIONAMIENTO", "!issued && purchase.status === 'pending'"]) {
    assert.ok(site.includes(text), `sitio público: ${text}`);
  }
  // El precio en puerta se configura junto al estacionamiento (alta, tanda existente y tanda nueva)
  assert.match(read("adminGt/index.html"), /doorField\('eParkingPrice'[\s\S]*doorField\('lDoor_'[\s\S]*doorField\('nDoor'/);
  assert.match(site, /lotDoorHtml\(l, e\)/);
  assert.match(read("organizadorGt/index.html"), /parking-price[\s\S]*saveStaffAccess/);
  const scanner = read("staffGt/index.html");
  for (const text of ["parking_pass", "PUEDE ESTACIONAR", "admitMatch", "vModes"]) {
    assert.ok(scanner.includes(text), `escáner: ${text}`);
  }
});

test("vencimiento del token: la estimación no se muestra en verde ni afirma que venció", () => {
  const run = common();
  const html = (expiry) => run(`tokenExpiryHtml(${JSON.stringify(expiry)})`);
  const at = (daysLeft, estimated) => html({ date: "2027-03-05", estimated, daysLeft });
  assert.match(at(90, false), /tag completed">Vence en 90 días<\/span>.*05\/03\/2027<\/small>/s);
  assert.match(at(90, true), /tag ">Vence en 90 días.*05\/03\/2027 · estimado/s);
  assert.match(at(30, true), /tag expiring">Vence en 30 días/);
  assert.match(at(1, false), /Vence en 1 día</);
  assert.match(at(0, false), /tag expiring">Vence hoy/);
  assert.match(at(-2, false), /tag failed">Venció hace 2 días/);
  assert.match(at(-2, true), /tag failed">Puede haber vencido/);
  assert.equal(run("tokenExpiryHtml(null)"), "");
});

test("lista de compras: entradas y estacionamiento en columnas separadas", () => {
  const run = common();
  const purchase = (extra) => ({
    id: "p", buyerName: "Ana", buyerEmail: "a@test.com", status: "pending", totalPrice: 1, quantity: 0,
    createdAt: "2027-01-01T00:00:00Z", Tickets: [], items: [], parkingPasses: [], ...extra,
  });
  const line = (lotName, quantity, kind) => ({ lotName, quantity, kind });
  const pass = { id: "s", code: "AAAAA-BBBBB", status: "valid", holderName: "Eva Sosa", plate: "AB123CD", lotName: "Playa" };
  const render = (list, parkingEvent) =>
    run(`buyersTable(${JSON.stringify(list)}, "e", () => "", ${parkingEvent})`);
  const cells = (html) => html.split("<tbody")[1].match(/<td role="cell"[\s\S]*?<\/td>/g);

  const mixed = purchase({
    quantity: 3, lotName: "1× General, 2× VIP, 1× Playa",
    items: [line("General", 1, "ticket"), line("VIP", 2, "ticket"), line("Playa", 1, "parking")],
    Tickets: [{ code: "CCCCC-DDDDD", status: "valid" }], parkingPasses: [pass],
  });
  let html = render([mixed], false);
  assert.match(html, />Estacionamiento<\/th>/);
  let [, tickets, parking] = cells(html);
  assert.match(tickets, /3 · <b>1× General, 2× VIP<\/b>.*CCCCC-DDDDD/s);
  assert.doesNotMatch(tickets, /Playa|AB123CD/);
  assert.match(parking, /1 · <b>Playa<\/b>.*AB123CD.*Eva Sosa/s);
  assert.doesNotMatch(parking, /General|CCCCC-DDDDD/);

  const onlyParking = purchase({ lotName: "Playa", items: [line("Playa", 1, "parking")], parkingPasses: [pass] });
  const onlyTickets = purchase({ quantity: 2, lotName: "VIP", items: [line("VIP", 2, "ticket")] });
  html = render([onlyParking, onlyTickets], true);
  const all = cells(html);
  assert.match(all[1], /class="bl-empty"/);
  assert.match(all[2], /AB123CD/);
  assert.match(all[8], /data-label="Entradas">2 · <b>VIP<\/b>/);
  assert.match(all[9], /class="bl-empty"/);

  // Con el filtro de tipo queda solo la columna elegida
  const only = (type) => run(`buyersTable(${JSON.stringify([mixed])}, "e", () => "", true, "${type}")`);
  assert.doesNotMatch(only("parking"), />Entradas<\/th>|CCCCC-DDDDD/);
  assert.doesNotMatch(only("tickets"), />Estacionamiento<\/th>|AB123CD/);

  // Nombre del archivo igual al del servidor
  const { filteredFileName } = require("../utils/buyersCsv");
  const filters = { status: "completed", type: "parking", q: "x" };
  assert.equal(
    run(`exportFileName("Fiesta de Año", ${JSON.stringify(filters)})`),
    filteredFileName("Fiesta de Año", filters)
  );
  assert.match(run("buyersShell(true)"), /id="bType"/);
  assert.doesNotMatch(run("buyersShell()"), /id="bType"/);

  // Sin estacionamiento en el evento ni en la página, la tabla es la de siempre
  assert.doesNotMatch(render([onlyTickets], false), /Estacionamiento|bl-split/);
});

test("«Guardar datos del evento» también guarda el precio en puerta escrito en una tanda", () => {
  const source = read("adminGt/index.html").match(/function changedDoorPrice\(\) \{[\s\S]*?\r?\n\}/)[0];
  const price = (fields) => {
    const ctx = { currentLotIds: ["a", "b", "c"], $: (id) => fields[id] || null };
    vm.createContext(ctx);
    return vm.runInContext(`${source}; changedDoorPrice()`, ctx);
  };
  const field = (value, prev = "") => ({ value, dataset: { prev } });
  assert.equal(price({ lDoor_b: field("20000"), nDoor: field("") }), 20000);
  assert.equal(price({ lDoor_b: field("", "20000"), lDoor_c: field("20000", "20000") }), null, "vaciarlo lo quita");
  assert.equal(price({ nDoor: field("18000", "20000") }), 18000);
  assert.equal(price({ lDoor_a: field("25000", "20000"), lDoor_b: field("25000", "20000") }), 25000);
  assert.equal(price({ lDoor_a: field("20000", "20000"), nDoor: field("20000", "20000") }), undefined, "sin cambios");
  assert.equal(price({}), undefined, "evento sin estacionamiento");
  assert.throws(() => price({ lDoor_a: field("1000"), lDoor_b: field("2000") }), /uno solo/);
});

// «Compradores» (PC.08; PLAN.md > P-5): lista paginada, búsqueda, forma de /stats, consultas por
// pedido, logs, permisos y `no-store`. SQLite en memoria. La búsqueda en Postgres es PC.12
const h = require("../testHelpers/buyersHarness");

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");

const Purchase = require("../models/Purchase");
const PurchaseItem = require("../models/PurchaseItem");
const ParkingPass = require("../models/ParkingPass");
const Ticket = require("../models/Ticket");
const User = require("../models/User");
const { parseListBody, buyersWhere, escapeLike } = require("../utils/buyersQuery");
const { rebuildEvent, COUNTERS } = require("../utils/salesTotals");
const { generateTicketCode } = require("../utils/ticketCode");

const { newEvent, newPack, item, checkout, pay, ok, as } = h;

before(h.start);
after(h.stop);

const url = (event, suffix = "") => `/api/purchases/event/${event.id}${suffix}`;
const list = async (event, body, who = "admin") => ok(await as(who, "POST", url(event, "/list"), body));
const names = (res) => res.purchases.map((p) => p.buyerName).sort();

const BASE = Date.parse("2026-04-01T12:00:00.000Z");

/** Compras directas en la base. Cada definición pisa los valores por defecto */
const seed = async (event, defs) => {
  const [lot] = event.lots;
  const purchases = defs.map((d, i) => ({
    id: crypto.randomUUID(), eventId: event.id, buyerName: `Persona ${i}`, buyerEmail: `p${i}@test.com`,
    status: "completed", lotId: lot.id, lotName: lot.name, unitPrice: 10, quantity: 1, totalPrice: 10,
    createdAt: new Date(BASE + i * 1000), ...d,
  }));
  await Purchase.bulkCreate(purchases, { validate: false });
  return purchases;
};

const newestFirst = (a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

// ---------------------------------------------------------------------------------------
// Validación del pedido
// ---------------------------------------------------------------------------------------

test("parseListBody: valores por defecto, tope de 20 y recorte de la búsqueda", () => {
  const defaults = { page: 1, pageSize: 20, status: "all", q: "" };
  assert.deepEqual(parseListBody(), defaults);
  assert.deepEqual(parseListBody({}), defaults);
  assert.deepEqual(parseListBody({ otro: 1 }), defaults);
  assert.equal(parseListBody({ pageSize: 50 }).pageSize, 20);
  assert.equal(parseListBody({ pageSize: 1e12 }).pageSize, 20);
  assert.equal(parseListBody({ pageSize: 1 }).pageSize, 1);
  assert.equal(parseListBody({ page: 10000 }).page, 10000);
  assert.equal(parseListBody({ q: "  ana  " }).q, "ana");
  assert.equal(parseListBody({ q: "   " }).q, "");
  assert.equal(parseListBody({ q: "a".repeat(100) }).q.length, 100);
  for (const status of ["all", "completed", "pending", "failed", "refunded"]) {
    assert.equal(parseListBody({ status }).status, status);
  }
});

const INVALID = [
  { page: 0 }, { page: -1 }, { page: 10001 }, { page: 1.5 }, { page: "2" }, { page: null },
  { pageSize: 0 }, { pageSize: -5 }, { pageSize: 2.5 }, { pageSize: "20" }, { pageSize: null },
  { status: "x" }, { status: "" }, { status: "Completed" }, { status: null }, { status: ["all"] },
  { q: "a".repeat(101) }, { q: ` ${"a".repeat(100)}` }, { q: 5 }, { q: null }, { q: ["a"] },
  { q: { $ne: "" } }, { q: "a\u0000b" },
];

test("pedidos inválidos: 400 con mensaje, no-store y sin consultar compras", async (t) => {
  const event = await newEvent();
  for (const body of [null, [], [1], "x", 3]) assert.ok(parseListBody(body).error, JSON.stringify(body));
  const sql = [];
  const real = h.sequelize.query;
  t.mock.method(h.sequelize, "query", function (query) {
    sql.push(String(query.query || query));
    return real.apply(this, arguments);
  });
  for (const body of [...INVALID, [], [{ page: 1 }]]) {
    const res = await as("admin", "POST", url(event, "/list"), body);
    const label = JSON.stringify(body);
    assert.equal(res.status, 400, label);
    assert.equal(res.body.success, false, label);
    assert.ok(res.body.message, label);
    assert.equal(res.body.purchases, undefined, label);
    assert.equal(res.headers.get("cache-control"), "no-store", label);
  }
  assert.ok(!sql.some((q) => q.includes("Purchases")));
});

test("sin cuerpo usa los valores por defecto; un formulario con página como texto da 400", async () => {
  const event = await newEvent();
  await seed(event, [{}]);
  assert.equal((await list(event, undefined)).total, 1);
  const form = await fetch(`${h.baseUrl()}${url(event, "/list")}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${h.tokens.admin}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: "page=2",
  });
  assert.equal(form.status, 400);
});

test("buyersWhere: los valores van solo por bind y los comodines escapados", () => {
  const eventId = crypto.randomUUID();
  const evil = `x'; DROP TABLE "Purchases"; --`;
  const { where, bind } = buyersWhere({ eventId, status: "pending", q: evil });
  assert.ok(!where.includes("DROP") && !where.includes(eventId) && !where.includes("pending"));
  assert.deepEqual(bind, [eventId, "pending", `%x'; drop table "purchases"; --%`]);
  assert.match(where, /ESCAPE '!'/);
  assert.equal(buyersWhere({ eventId, status: "all", q: "" }).where, '"Purchase"."eventId" = $1');
  assert.equal(escapeLike("100% a_b ! \\ [x]"), "100!% a!_b !! \\ [x]");
});

// ---------------------------------------------------------------------------------------
// Paginado, forma y filtros
// ---------------------------------------------------------------------------------------

test("25 compras: 20 + 5, más nuevas primero, sin repetidos ni faltantes, aun con fechas empatadas", async () => {
  const event = await newEvent();
  // Grupos de 6 con la misma fecha: los empates cruzan el corte de página
  const all = await seed(event, Array.from({ length: 25 }, (_, i) => ({
    createdAt: new Date(BASE + Math.floor(i / 6) * 1000),
  })));
  const expected = [...all].sort(newestFirst).map((p) => p.id);

  const first = await list(event, {});
  assert.deepEqual(
    Object.keys(first).sort(),
    ["page", "pageSize", "purchases", "success", "total", "totalPages"]
  );
  assert.deepEqual([first.page, first.pageSize, first.total, first.totalPages], [1, 20, 25, 2]);
  assert.equal(first.purchases.length, 20);
  const second = await list(event, { page: 2 });
  assert.equal(second.purchases.length, 5);
  assert.deepEqual([...first.purchases, ...second.purchases].map((p) => p.id), expected);
  assert.deepEqual((await list(event, {})).purchases.map((p) => p.id), expected.slice(0, 20), "estable");

  assert.equal((await list(event, { pageSize: 50 })).purchases.length, 20);
  const small = [];
  for (let page = 1; page <= 4; page++) small.push(...(await list(event, { page, pageSize: 7 })).purchases);
  assert.deepEqual(small.map((p) => p.id), expected);

  for (const page of [3, 10000]) {
    const beyond = await list(event, { page });
    assert.deepEqual([beyond.purchases, beyond.total, beyond.totalPages, beyond.page], [[], 25, 2, page]);
  }
});

test("20 compras justas son una página; un evento sin compras devuelve 0 páginas", async () => {
  const event = await newEvent();
  assert.deepEqual(await list(event, {}), {
    success: true, purchases: [], page: 1, pageSize: 20, total: 0, totalPages: 0,
  });
  await seed(event, Array.from({ length: 20 }, () => ({})));
  const res = await list(event, {});
  assert.deepEqual([res.purchases.length, res.totalPages], [20, 1]);
});

test("cada compra tiene la misma forma que antes, con líneas y entradas completas y ordenadas", async () => {
  const event = await newEvent([["General"], ["VIP", { price: 3000 }]]);
  const [general, vip] = event.lots;
  const pack = await newPack(event, general, 3, 10);
  await pay(event, { items: [item(general, 2), item(vip, 3)], packs: [{ packId: pack.id, count: 1 }] });
  await checkout(event, { items: [item(vip, 1)] });
  await h.courtesy(event, 2);

  // La consulta anterior a la paginación
  const before = await Purchase.findAll({
    where: { eventId: event.id },
    include: [
      { model: Ticket, attributes: ["code", "status", "holderName", "usedAt", "lotId", "lotName"] },
      {
        model: PurchaseItem, as: "items",
        attributes: ["lotId", "lotName", "unitPrice", "quantity", "packSize", "discountPercent", "kind"],
      },
      { model: ParkingPass, as: "parkingPasses" },
    ],
    order: [["createdAt", "DESC"], [Ticket, "code", "ASC"]],
  });
  // `fee` (detalle de cobro de la pasarela) es un campo agregado después: se compara aparte
  const normalize = (purchases) =>
    JSON.parse(JSON.stringify(purchases)).map(({ fee, ...p }) => ({
      ...p,
      items: p.items.map(({ id, ...i }) => i).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      Tickets: p.Tickets.map(({ id, ...x }) => x),
    }));
  const res = await list(event, {});
  assert.deepEqual(normalize(res.purchases), normalize(before));
  assert.ok(res.purchases.every((p) => "fee" in p), "cada compra trae su detalle de cobro (o null)");
  assert.equal(res.total, 3, "la unidad es la compra, no la línea ni la entrada");
  assert.deepEqual(res.purchases.map((p) => p.Tickets.length), [2, 0, 8]);
  for (const p of res.purchases) {
    const codes = p.Tickets.map((x) => x.code);
    assert.deepEqual(codes, [...codes].sort());
  }
  // Una por página: el cruce líneas x entradas no recorta nada
  const one = await list(event, { pageSize: 1, page: 3 });
  assert.deepEqual([one.purchases[0].items.length, one.purchases[0].Tickets.length], [3, 8]);
});

test("filtro por estado, combinado con la búsqueda y las páginas", async () => {
  const event = await newEvent();
  const statuses = ["completed", "pending", "failed", "refunded"];
  await seed(event, Array.from({ length: 100 }, (_, i) => ({
    status: statuses[i % 4], buyerName: i % 2 ? `Impar ${i}` : `Par ${i}`,
  })));
  for (const status of statuses) {
    const res = await list(event, { status });
    assert.deepEqual([res.total, res.totalPages], [25, 2], status);
    assert.ok(res.purchases.every((p) => p.status === status), status);
  }
  assert.equal((await list(event, { status: "all" })).total, 100);
  const both = await list(event, { status: "pending", q: "impar", page: 2 });
  assert.deepEqual([both.total, both.totalPages, both.purchases.length], [25, 2, 5]);
  assert.equal((await list(event, { status: "completed", q: "impar" })).total, 0);
});

// ---------------------------------------------------------------------------------------
// Búsqueda
// ---------------------------------------------------------------------------------------

test("busca por nombre, email, lote de la compra y código, sin distinguir mayúsculas y solo en el evento", async () => {
  const event = await newEvent();
  const other = await newEvent();
  const [ana, beto] = await seed(event, [
    { buyerName: "Ana Gómez", buyerEmail: "ana.gomez@correo.com", lotName: "Preventa" },
    { buyerName: "Beto Ruiz", buyerEmail: "BETO@Correo.com", lotName: "2× Preventa, 1× Palco" },
  ]);
  const [intruder] = await seed(other, [
    { buyerName: "Ana Intrusa", buyerEmail: "ana.gomez@correo.com", lotName: "Preventa" },
  ]);
  const ticket = (p, eventId, code) => Ticket.create({ eventId, purchaseId: p.id, code });
  await ticket(ana, event.id, "AAAAA-11111");
  await ticket(ana, event.id, "AAAAA-22222");
  await ticket(beto, event.id, "BBBBB-33333");
  await ticket(intruder, other.id, "CCCCC-44444");

  const cases = [
    ["ana", ["Ana Gómez"]],
    ["ANA GÓMEZ".replace("Ó", "ó"), ["Ana Gómez"]],
    ["gómez", ["Ana Gómez"]],
    ["ruiz", ["Beto Ruiz"]],
    ["ana.gomez@", ["Ana Gómez"]],
    ["beto@correo.com", ["Beto Ruiz"]],
    ["correo.com", ["Ana Gómez", "Beto Ruiz"]],
    ["preventa", ["Ana Gómez", "Beto Ruiz"]],
    ["palco", ["Beto Ruiz"]],
    ["AAAAA-22222", ["Ana Gómez"]],
    ["aaaaa", ["Ana Gómez"]],
    ["333", ["Beto Ruiz"]],
    ["  beto  ", ["Beto Ruiz"]],
    ["CCCCC-44444", []],
    ["intrusa", []],
    ["nadie", []],
    ["AAAAA22222", []], // como antes: el código se busca tal como está escrito
  ];
  for (const [q, expected] of cases) {
    const res = await list(event, { q });
    assert.deepEqual(names(res), expected, q);
    assert.equal(res.total, expected.length, `${q}: una compra con dos entradas cuenta una vez`);
  }
  assert.equal((await list(event, { q: "   " })).total, 2);
  // La búsqueda trae la compra completa, no solo la entrada que coincidió
  assert.equal((await list(event, { q: "11111" })).purchases[0].Tickets.length, 2);
});

test("comodines, comillas, barra invertida y texto SQL se buscan literalmente", async () => {
  const event = await newEvent();
  const odd = [
    "100% Real", "100 Real", "guion_bajo", "guionXbajo", "Hola!", "Hola?", "O'Brien", 'Comillas "dobles"',
    "barra\\invertida", "barra/invertida", "[corchetes]", "Robert'); DROP TABLE \"Purchases\";--", "a$1b",
  ];
  await seed(event, odd.map((buyerName, i) => ({ buyerName, buyerEmail: `z${i}@z.com`, lotName: "L" })));
  const only = async (q, expected) => assert.deepEqual(names(await list(event, { q })), [...expected].sort(), q);
  await only("%", ["100% Real"]);
  await only("0% R", ["100% Real"]);
  await only("_", ["guion_bajo"]);
  await only("n_b", ["guion_bajo"]);
  await only("!", ["Hola!"]);
  await only("!!", []);
  await only("!%", []);
  await only("'", ["O'Brien", "Robert'); DROP TABLE \"Purchases\";--"]);
  await only('"dobles"', ['Comillas "dobles"']);
  await only("\\", ["barra\\invertida"]);
  await only("[corchetes]", ["[corchetes]"]);
  await only("DROP TABLE", ["Robert'); DROP TABLE \"Purchases\";--"]);
  await only("' OR 1=1 --", []);
  await only("$1", ["a$1b"]);
  await only("%%%", []);
  assert.equal((await list(event, {})).total, odd.length);
});

test("la búsqueda distingue acentos y no distingue mayúsculas en letras sin acento", async () => {
  const event = await newEvent();
  await seed(event, [{ buyerName: "José Núñez" }, { buyerName: "Jose Nunez" }]);
  const search = async (q) => names(await list(event, { q }));
  assert.deepEqual(await search("josé"), ["José Núñez"]);
  assert.deepEqual(await search("JOSÉ"), ["José Núñez"]);
  assert.deepEqual(await search("jose"), ["Jose Nunez"]);
  assert.deepEqual(await search("núñez"), ["José Núñez"]);
  assert.deepEqual(await search("NUNEZ"), ["Jose Nunez"]);
});

test("un nombre con mayúscula acentuada se encuentra en cualquier caja, sin ignorar el acento", async () => {
  const event = await newEvent();
  await seed(event, [{ buyerName: "Ángel Ñandú" }, { buyerName: "Angel Nandu" }]);
  const search = async (q) => names(await list(event, { q }));
  // La última: acentos tipeados como letra + marca combinada (NFD)
  for (const q of ["Ángel", "Ñandú", "ángel", "ÁNGEL ÑANDÚ", "ñandú", "Ángel".normalize("NFD")]) {
    assert.deepEqual(await search(q), ["Ángel Ñandú"], q);
  }
  for (const q of ["Angel", "NANDU"]) assert.deepEqual(await search(q), ["Angel Nandu"], q);

  // Todas las mayúsculas que se convierten a mano, en las tres columnas de texto
  const letters = "ÁÉÍÓÚÜÑÀÈÌÒÙÇ";
  const other = await newEvent();
  await seed(other, [
    { buyerName: `n ${letters}` },
    { buyerName: "correo", buyerEmail: "Ç@test.com" },
    { buyerName: "lote", lotName: "Platea ÜÒ" },
  ]);
  for (const letter of letters) {
    assert.ok((await list(other, { q: `n ${letters}`.replace(letter, letter.toLowerCase()) })).total === 1, letter);
  }
  assert.equal((await list(other, { q: letters.toLowerCase() })).total, 1);
  assert.equal((await list(other, { q: "ç@TEST" })).total, 1);
  assert.equal((await list(other, { q: "platea üò" })).total, 1);
});

test("campos extra del cuerpo o de la query no cambian el evento ni el filtro", async () => {
  const mine = await newEvent([["Mío"]], { organizerId: h.users.orgA.id });
  const other = await newEvent([["Ajeno"]], { organizerId: h.users.orgB.id });
  await seed(mine, [{ buyerName: "Propia" }]);
  await seed(other, [{ buyerName: "Ajena" }]);
  const res = await list(
    mine,
    { eventId: other.id, where: { eventId: other.id }, include: [], attributes: ["password"], limit: 1000 },
    "orgA"
  );
  assert.deepEqual(names(res), ["Propia"]);
  const query = ok(await as("orgA", "GET", url(mine, `?eventId=${other.id}`)));
  assert.deepEqual(names(query), ["Propia"]);
});

test("GET /event/:id es el alias: página 1, todas, 20, ignora la query y ya no trae stats", async () => {
  const event = await newEvent();
  await seed(event, Array.from({ length: 23 }, (_, i) => ({ status: i % 2 ? "pending" : "completed" })));
  const post = await list(event, {});
  const get = ok(await as("admin", "GET", url(event, "?page=2&pageSize=1&status=pending&q=Persona%201")));
  assert.deepEqual(get, post);
  assert.deepEqual([get.page, get.pageSize, get.total, get.purchases.length], [1, 20, 23, 20]);
  assert.equal(get.stats, undefined);
});

// ---------------------------------------------------------------------------------------
// /stats: forma de la respuesta
// ---------------------------------------------------------------------------------------

test("/stats: filas guardadas, lotes y packs con los campos del contrato", async () => {
  const empty = await newEvent();
  const none = ok(await as("admin", "GET", url(empty, "/stats")));
  assert.deepEqual([none.rows, none.packs, none.lots.length], [[], [], 1]);

  const event = await newEvent([["General"], ["Después", { afterPrevious: true, quantity: 5 }]], {
    organizerId: h.users.orgA.id,
  });
  const [general, next] = event.lots;
  await newPack(event, general, 2, 12.5);
  await pay(event, { items: [item(general, 2)] });
  await h.courtesy(event, 1);
  const started = Date.now();
  const res = await as("orgA", "GET", url(event, "/stats?page=9"));
  const body = ok(res);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(Object.keys(body).sort(), ["generatedAt", "lots", "packs", "rows", "success"]);
  assert.ok(Date.parse(body.generatedAt) >= started - 1000);
  assert.equal(new Date(body.generatedAt).toISOString(), body.generatedAt);
  assert.deepEqual(body.lots, [
    { id: general.id, name: "General", position: 0, quantity: 100, ticketsAvailable: 98, locked: false, kind: "ticket" },
    { id: next.id, name: "Después", position: 1, quantity: 5, ticketsAvailable: 5, locked: true, kind: "ticket" },
  ]);
  assert.deepEqual(body.packs, [{ lotId: general.id, quantity: 2, discountPercent: 12.5 }]);
  for (const row of body.rows) {
    assert.deepEqual(
      Object.keys(row).sort(),
      ["discountPercent", "kind", "lastSaleAt", "lotId", "lotName", "packSize", ...COUNTERS].sort()
    );
    for (const c of COUNTERS) assert.equal(typeof row[c], "number", c);
  }
  // El organizador recibe las mismas filas que el admin (ocultar cortesías es de su pantalla)
  assert.deepEqual(body.rows, ok(await as("admin", "GET", url(event, "/stats"))).rows);
  assert.equal(body.rows.find((r) => r.kind === "event").courtesyTickets, 1);
});

// ---------------------------------------------------------------------------------------
// Consultas por pedido
// ---------------------------------------------------------------------------------------

/** SQL de cada consulta del pedido, sin las de autenticación y acceso al evento */
const queriesOf = async (t, request) => {
  const sql = [];
  const real = h.sequelize.query;
  t.mock.method(h.sequelize, "query", function (query) {
    sql.push(typeof query === "string" ? query : query.query);
    return real.apply(this, arguments);
  });
  const res = await request();
  h.sequelize.query.mock.restore();
  ok(res);
  assert.match(sql[0], /FROM `Users`/);
  assert.match(sql[1], /FROM `Events`/);
  return { sql: sql.slice(2), body: res.body };
};

test("las consultas de /stats y /list no crecen con las compras; /stats no toca compras ni agrupa", async (t) => {
  const build = async (count) => {
    const event = await newEvent([["General"], ["VIP"]]);
    const purchases = await seed(event, Array.from({ length: count }, () => ({})));
    await PurchaseItem.bulkCreate(purchases.map((p) => ({
      purchaseId: p.id, lotId: event.lots[0].id, lotName: "General", unitPrice: 10, quantity: 1,
    })));
    await Ticket.bulkCreate(purchases.map((p) => ({
      eventId: event.id, purchaseId: p.id, code: generateTicketCode(),
    })));
    await rebuildEvent(event.id, { repair: true, report: false });
    return event;
  };
  const small = await build(5);
  const big = await build(200);

  const measure = async (event) => ({
    stats: await queriesOf(t, () => as("admin", "GET", url(event, "/stats"))),
    list: await queriesOf(t, () => as("admin", "POST", url(event, "/list"), {})),
    search: await queriesOf(t, () => as("admin", "POST", url(event, "/list"), { q: "persona", status: "completed" })),
    empty: await queriesOf(t, () => as("admin", "POST", url(event, "/list"), { page: 999 })),
  });
  const a = await measure(small);
  const b = await measure(big);
  const counts = (m) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.sql.length]));
  // La lista suma una consulta fija para los estacionamientos de la página
  assert.deepEqual(counts(a), { stats: 3, list: 4, search: 4, empty: 2 });
  assert.deepEqual(counts(b), counts(a));
  assert.equal(b.list.body.purchases.length, 20);

  for (const query of b.stats.sql) {
    assert.doesNotMatch(query, /`(Purchases|PurchaseItems|Tickets)`|"(Purchases|PurchaseItems|Tickets)"/);
    assert.doesNotMatch(query, /\b(SUM|COUNT|GROUP BY)\b/i);
  }
  assert.equal(b.stats.sql.filter((q) => q.includes("`SalesTotals`")).length, 1);
  const [count, ids, page] = b.search.sql;
  assert.match(count, /SELECT COUNT\(\*\)/);
  assert.match(ids, /LIMIT \$\d+ OFFSET \$\d+/);
  assert.doesNotMatch(ids, /JOIN/i);
  assert.doesNotMatch(page, /\bLIMIT\b/i, "las compras de la página se traen sin límite sobre el join");
  assert.ok(!b.search.sql.some((q) => q.toLowerCase().includes("%persona%")), "la búsqueda va por bind");
});

// ---------------------------------------------------------------------------------------
// Logs y errores
// ---------------------------------------------------------------------------------------

const captureLogs = (t) => {
  const lines = [];
  for (const method of ["log", "error", "warn", "info"]) {
    t.mock.method(console, method, (...args) => lines.push(args.map(String).join(" ")));
  }
  return lines;
};

test("ni el texto buscado ni la query string aparecen en los logs", async (t) => {
  const event = await newEvent();
  const lines = captureLogs(t);
  await list(event, { q: "buscada@secreta.com" });
  ok(await as("admin", "GET", url(event, "?q=enlaquery@secreta.com")));
  ok(await as("admin", "GET", url(event, "/stats?email=enlaquery@secreta.com")));
  await as("admin", "POST", url(event, "/list?q=enlaquery@secreta.com"), { page: 0 });
  assert.ok(lines.includes(`POST ${url(event, "/list")}`), lines.join("\n"));
  assert.doesNotMatch(lines.join("\n"), /secreta/);
});

test("un error de la base en la lista: 500 genérico, no-store y log sin SQL ni la búsqueda", async (t) => {
  const event = await newEvent();
  const lines = captureLogs(t);
  const real = h.sequelize.query;
  t.mock.method(h.sequelize, "query", function (query) {
    if (String(query).startsWith("SELECT COUNT")) {
      const error = new Error(`SQLITE_ERROR: ${query} -- buscada@secreta.com`);
      error.name = "SequelizeDatabaseError";
      error.original = { code: "SQLITE_ERROR" };
      return Promise.reject(error);
    }
    return real.apply(this, arguments);
  });
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "development";
  t.after(() => {
    process.env.NODE_ENV = previous;
  });
  const res = await as("admin", "POST", url(event, "/list"), { q: "buscada@secreta.com" });
  assert.equal(res.status, 500);
  assert.deepEqual(res.body, { success: false, message: "Error al obtener las compras del evento" });
  assert.equal(res.headers.get("cache-control"), "no-store");
  const log = lines.join("\n");
  assert.ok(log.includes(`Error al listar las compras del evento ${event.id}: SequelizeDatabaseError (SQLITE_ERROR)`));
  assert.doesNotMatch(log, /secreta|SELECT/);
});

test("un error al leer lotes en /stats: 500 genérico con no-store", async (t) => {
  const event = await newEvent();
  captureLogs(t);
  const Pack = require("../models/Pack");
  t.mock.method(Pack, "findAll", async () => {
    throw new Error("fallo simulado con dato filtrado@test.com");
  });
  const res = await as("admin", "GET", url(event, "/stats"));
  assert.equal(res.status, 500);
  assert.deepEqual(res.body, { success: false, message: "Error al obtener las estadísticas del evento" });
  assert.equal(res.headers.get("cache-control"), "no-store");
});

// ---------------------------------------------------------------------------------------
// Permisos
// ---------------------------------------------------------------------------------------

const ROUTES = [
  ["GET", ""],
  ["GET", "/stats"],
  ["POST", "/list"],
  ["GET", "/export"],
];

test("permisos de las cuatro rutas: admin y organizador del evento sí; el resto no; siempre no-store", async () => {
  const event = await newEvent([["General"]], { organizerId: h.users.orgA.id });
  const orphan = await newEvent();
  await pay(event, { items: [item(event.lots[0], 1)], buyerEmail: "privada@test.com" });
  const stale = h.sign(h.users.orgA);
  const expired = jwt.sign({ id: h.users.orgA.id, v: 0, exp: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_SECRET);
  const ghost = jwt.sign({ id: crypto.randomUUID(), v: 0 }, process.env.JWT_SECRET);

  const attempt = async (eventId, token, status, who) => {
    for (const [method, suffix] of ROUTES) {
      const label = `${who}: ${method} ${suffix || "/"}`;
      const res = await h.request(method, `/api/purchases/event/${eventId}${suffix}`, { token });
      assert.equal(res.status, status, label);
      assert.equal(res.headers.get("cache-control"), "no-store", label);
      const text = await res.text();
      if (status !== 200) {
        assert.equal(JSON.parse(text).success, false, label);
        assert.doesNotMatch(text, /privada|"rows"|"purchases"|"lots"/, label);
        assert.equal(res.headers.get("content-disposition"), null, label);
      }
    }
  };
  await attempt(event.id, h.tokens.admin, 200, "admin");
  await attempt(event.id, h.tokens.orgA, 200, "organizador del evento");
  await attempt(event.id, h.tokens.orgB, 403, "organizador de otro evento");
  await attempt(orphan.id, h.tokens.orgA, 403, "evento sin organizador");
  await attempt(event.id, h.tokens.staff, 403, "staff asignado");
  await attempt(event.id, undefined, 401, "sin token");
  await attempt(event.id, "basura", 401, "token inválido");
  await attempt(event.id, expired, 401, "token vencido");
  await attempt(event.id, ghost, 401, "usuario inexistente");
  await attempt(crypto.randomUUID(), h.tokens.admin, 404, "evento inexistente");
  await attempt(crypto.randomUUID(), h.tokens.orgA, 404, "evento inexistente (organizador)");
  await attempt(crypto.randomUUID(), undefined, 401, "inexistente sin token");

  await User.update({ tokenVersion: 1 }, { where: { id: h.users.orgA.id } });
  await attempt(event.id, stale, 401, "token anterior al cambio de clave");
  await User.update({ tokenVersion: 0 }, { where: { id: h.users.orgA.id } });
});

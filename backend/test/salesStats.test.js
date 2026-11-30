// Unitarios de utils/salesStats.js (ES.03; PLAN.md > E-3 y E-4). Función pura: sin base ni servidor
const { test } = require("node:test");
const assert = require("node:assert/strict");

const { buildSalesStats } = require("../utils/salesStats");
const { lockedLotIds } = require("../utils/tiers");

let seq = 0;
const id = (prefix) => `${prefix}-${++seq}`;

const lot = (lotId, name, extra = {}) => ({
  id: lotId,
  name,
  position: 0,
  quantity: 100,
  ticketsAvailable: 100,
  ...extra,
});

const line = (lotId, quantity, unitPrice, extra = {}) => ({
  lotId,
  lotName: lotId.toUpperCase(),
  unitPrice,
  quantity,
  packSize: null,
  discountPercent: null,
  ...extra,
});

const ticket = (lotId = null, status = "valid") => ({ lotId, status });

const cents = (value) => Math.round(Number(value) * 100);

// Compra con líneas; el total sale de las líneas salvo que se indique otro
const buy = (items, extra = {}) => {
  const quantity = items.reduce((s, i) => s + i.quantity, 0);
  const totalPrice = items.reduce((s, i) => s + cents(i.unitPrice) * i.quantity, 0) / 100;
  const tickets = items.flatMap((i) => Array.from({ length: i.quantity }, () => ticket(i.lotId)));
  return {
    id: id("c"),
    status: "completed",
    courtesy: false,
    lotId: null,
    quantity,
    totalPrice,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    items,
    Tickets: tickets,
    ...extra,
  };
};

// Compra anterior a los carritos: sin líneas, el lote vive en la compra
const legacy = (extra = {}) => ({
  id: id("v"),
  status: "completed",
  courtesy: false,
  lotId: "a",
  lotName: "A",
  unitPrice: 100,
  quantity: 2,
  totalPrice: 200,
  createdAt: new Date("2025-01-01T00:00:00Z"),
  items: [],
  Tickets: [ticket(), ticket()],
  ...extra,
});

const courtesy = (quantity, extra = {}) => ({
  id: id("k"),
  status: "completed",
  courtesy: true,
  lotId: null,
  lotName: null,
  unitPrice: null,
  quantity,
  totalPrice: 0,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  items: [],
  Tickets: Array.from({ length: quantity }, () => ticket()),
  ...extra,
});

const byId = (stats, lotId) => stats.lots.find((l) => l.lotId === lotId);
const single = (row) => row.breakdown.find((b) => b.kind === "single");
const packRows = (row) => row.breakdown.filter((b) => b.kind === "pack");

// Invariantes de E-3: valen para cualquier juego de datos
const assertInvariants = (stats) => {
  const noLot = stats.noLot || { sold: 0, revenue: 0 };
  assert.equal(
    stats.lots.reduce((s, l) => s + l.sold, 0) + noLot.sold,
    stats.totals.sold,
    "suma de vendidas"
  );
  assert.equal(
    stats.lots.reduce((s, l) => s + cents(l.revenue), 0) +
      cents(noLot.revenue) +
      cents(stats.roundingAdjustment),
    cents(stats.totals.revenue),
    "suma de recaudado en centavos"
  );
  for (const row of stats.lots) {
    assert.equal(row.breakdown.reduce((s, b) => s + b.tickets, 0), row.sold, `desglose ${row.name}`);
    assert.equal(
      row.breakdown.reduce((s, b) => s + cents(b.revenue), 0),
      cents(row.revenue),
      `recaudado del desglose ${row.name}`
    );
  }
};

test("sin argumentos con datos: todo en cero, sin grupos extra", () => {
  assert.deepEqual(buildSalesStats({}), {
    totals: {
      sold: 0, revenue: 0, courtesies: 0, admitted: 0, admittable: 0, available: 0, pending: 0,
    },
    lots: [],
    noLot: null,
    roundingAdjustment: 0,
  });
});

test("tandas sin ventas: todas en el orden recibido, con la forma exacta de E-4 y sus estados", () => {
  const lots = [
    lot("z", "General 1", { position: 0, eventId: "e", afterPrevious: false }),
    lot("m", "General 2", { position: 1, eventId: "e", afterPrevious: true }),
    lot("a", "VIP", { position: 2, eventId: "e", afterPrevious: false, quantity: 20, ticketsAvailable: 20 }),
  ];
  const stats = buildSalesStats({ lots, lockedIds: lockedLotIds(lots), packs: [], purchases: [] });

  assert.deepEqual(stats.lots.map((l) => l.name), ["General 1", "General 2", "VIP"]);
  assert.deepEqual(stats.lots.map((l) => l.status), ["on_sale", "locked", "on_sale"]);
  assert.equal(stats.totals.available, 220);
  assert.deepEqual(stats.lots[1], {
    lotId: "m",
    name: "General 2",
    position: 1,
    soldAs: [],
    deleted: false,
    status: "locked",
    quantity: 100,
    available: 100,
    sold: 0,
    revenue: 0,
    pending: 0,
    refunded: 0,
    admitted: 0,
    breakdown: [{ kind: "single", tickets: 0, revenue: 0 }],
  });
});

test("estado: agotada tiene prioridad sobre próximamente; lockedIds admite array o Set", () => {
  const lots = [
    lot("a", "A", { ticketsAvailable: 0 }),
    lot("b", "B", { ticketsAvailable: 0 }),
    lot("c", "C"),
    lot("d", "D"),
  ];
  for (const lockedIds of [["b", "c"], new Set(["b", "c"])]) {
    const stats = buildSalesStats({ lots, lockedIds });
    assert.deepEqual(stats.lots.map((l) => l.status), ["sold_out", "sold_out", "locked", "on_sale"]);
  }
});

test("sueltas, pack, suelta + pack del mismo lote y dos lotes: vendidas, paquetes y recaudado por fila", () => {
  const pack = { packSize: 4, discountPercent: 10 };
  const purchases = [
    buy([line("a", 2, 1000)]),
    buy([line("a", 4, 900, pack)]),
    buy([line("a", 1, 1000), line("a", 8, 900, pack)]),
    buy([line("a", 1, 1000), line("b", 3, 3000)]),
  ];
  const stats = buildSalesStats({
    lots: [lot("a", "A"), lot("b", "B")],
    packs: [{ lotId: "a", quantity: 4, discountPercent: 10 }],
    purchases,
  });

  const a = byId(stats, "a");
  assert.equal(a.sold, 16);
  assert.equal(a.revenue, 4000 + 12 * 900);
  assert.deepEqual(a.breakdown, [
    { kind: "single", tickets: 4, revenue: 4000 },
    { kind: "pack", packSize: 4, discountPercent: 10, packs: 3, tickets: 12, revenue: 10800, offered: true },
  ]);
  const b = byId(stats, "b");
  assert.equal(b.sold, 3);
  assert.equal(b.revenue, 9000);
  assert.deepEqual(b.breakdown, [{ kind: "single", tickets: 3, revenue: 9000 }]);
  assert.equal(stats.totals.sold, 19);
  assert.equal(stats.totals.revenue, 23800);
  assert.equal(stats.totals.admittable, 19);
  assert.equal(stats.noLot, null);
  assert.equal(stats.roundingAdjustment, 0);
  assertInvariants(stats);
});

test("paquetes: filas por tamaño y %, ordenadas; % viejo sin oferta y pack actual sin ventas en 0", () => {
  const stats = buildSalesStats({
    lots: [lot("a", "A")],
    packs: [
      { lotId: "a", quantity: 4, discountPercent: 15 },
      { lotId: "a", quantity: 2, discountPercent: 5 },
    ],
    purchases: [
      buy([line("a", 4, 900, { packSize: 4, discountPercent: 10 })]),
      buy([line("a", 6, 800, { packSize: 6, discountPercent: 20 })]),
    ],
  });
  assert.deepEqual(
    packRows(byId(stats, "a")).map((r) => [r.packSize, r.discountPercent, r.packs, r.tickets, r.offered]),
    [
      [2, 5, 0, 0, true],
      [4, 10, 1, 4, false],
      [4, 15, 0, 0, true],
      [6, 20, 1, 6, false],
    ]
  );
  assertInvariants(stats);
});

test("el % de un paquete se normaliza a 2 decimales (texto de Postgres y número son la misma fila)", () => {
  const stats = buildSalesStats({
    lots: [lot("a", "A")],
    packs: [{ lotId: "a", quantity: 2, discountPercent: 7 }],
    purchases: [
      buy([line("a", 2, "93.00", { packSize: 2, discountPercent: "7.00" })]),
      buy([line("a", 4, 93, { packSize: 2, discountPercent: 7 })]),
    ],
  });
  const rows = packRows(byId(stats, "a"));
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    kind: "pack", packSize: 2, discountPercent: 7, packs: 3, tickets: 6, revenue: 558, offered: true,
  });
});

test("el mismo paquete en dos lotes distintos no se mezcla, y un pack de un lote ajeno se ignora", () => {
  const pack = { packSize: 2, discountPercent: 10 };
  const stats = buildSalesStats({
    lots: [lot("a", "A"), lot("b", "B")],
    packs: [
      { lotId: "a", quantity: 2, discountPercent: 10 },
      { lotId: "no-existe", quantity: 3, discountPercent: 10 },
    ],
    purchases: [buy([line("b", 2, 90, pack)])],
  });
  assert.equal(stats.lots.length, 2, "un pack huérfano no crea un grupo");
  assert.deepEqual(packRows(byId(stats, "a")).map((r) => [r.tickets, r.offered]), [[0, true]]);
  assert.deepEqual(packRows(byId(stats, "b")).map((r) => [r.tickets, r.offered]), [[2, false]]);
});

test("redondeo: importes en centavos exactos aunque lleguen como texto o den decimales binarios", () => {
  const pack = { packSize: 3, discountPercent: "7.00" };
  const purchases = [
    buy([line("a", 3, "3099.69", pack)], { totalPrice: "9299.07" }),
    ...Array.from({ length: 10 }, () => buy([line("a", 1, 0.1)], { totalPrice: 0.1 })),
    buy([line("a", 1, 0.2)], { totalPrice: 0.2 }),
  ];
  const stats = buildSalesStats({ lots: [lot("a", "A")], purchases });
  const a = byId(stats, "a");
  assert.equal(single(a).revenue, 1.2);
  assert.equal(packRows(a)[0].revenue, 9299.07);
  assert.equal(a.revenue, 9300.27);
  assert.equal(stats.totals.revenue, 9300.27);
  assert.equal(stats.roundingAdjustment, 0);
  assertInvariants(stats);
});

test("si el total de una compra no coincide con sus líneas, la diferencia va al ajuste (en más y en menos)", () => {
  const up = buildSalesStats({
    lots: [lot("a", "A")],
    purchases: [legacy({ unitPrice: 33.333333, quantity: 3, totalPrice: 100, Tickets: [] })],
  });
  assert.equal(byId(up, "a").revenue, 99.99);
  assert.equal(up.roundingAdjustment, 0.01);
  assert.equal(up.totals.revenue, 100);
  assertInvariants(up);

  const down = buildSalesStats({
    lots: [lot("a", "A")],
    purchases: [buy([line("a", 3, 33.34)], { totalPrice: 100 })],
  });
  assert.equal(down.roundingAdjustment, -0.02);
  assertInvariants(down);

  // Las diferencias se acumulan: dos que se compensan dan 0
  const both = buildSalesStats({
    lots: [lot("a", "A")],
    purchases: [
      buy([line("a", 1, 10)], { totalPrice: 10.01 }),
      buy([line("a", 1, 10)], { totalPrice: 9.99 }),
    ],
  });
  assert.equal(both.roundingAdjustment, 0);
});

test("el ajuste de redondeo solo mira compras vendidas (no pendientes, devueltas ni fallidas)", () => {
  const purchases = ["pending", "refunded", "failed"].map((status) =>
    buy([line("a", 1, 10)], { status, totalPrice: 999 })
  );
  const stats = buildSalesStats({ lots: [lot("a", "A")], purchases });
  assert.equal(stats.roundingAdjustment, 0);
  assert.equal(stats.totals.revenue, 0);
});

test("compra vieja sin líneas con lote suma como suelta; sin lote ni líneas va a «Sin lote»", () => {
  const stats = buildSalesStats({
    lots: [lot("a", "A")],
    purchases: [
      legacy(),
      // items ausente (undefined) se trata igual que vacío
      legacy({ items: undefined, quantity: 1, totalPrice: "100.00", Tickets: [ticket()] }),
      legacy({ lotId: null, lotName: null, unitPrice: null, quantity: 3, totalPrice: "451.50", Tickets: [ticket(null, "used"), ticket(), ticket()] }),
      legacy({ lotId: null, lotName: null, unitPrice: null, quantity: 1, totalPrice: 50, Tickets: [ticket()] }),
    ],
  });
  const a = byId(stats, "a");
  assert.equal(a.sold, 3);
  assert.equal(a.revenue, 300);
  assert.deepEqual(a.breakdown, [{ kind: "single", tickets: 3, revenue: 300 }]);
  assert.deepEqual(stats.noLot, { sold: 4, revenue: 501.5 });
  assert.equal(stats.totals.sold, 7);
  assert.equal(stats.totals.revenue, 801.5);
  assert.equal(stats.totals.admitted, 1);
  assert.equal(a.admitted, 0, "el ingreso sin lote no se asigna a ninguna tanda");
  assert.equal(stats.roundingAdjustment, 0);
  assertInvariants(stats);
});

test("compra vieja sin lote en pago o devuelta: no crea «Sin lote» ni suma vendidas", () => {
  const noLot = { lotId: null, lotName: null, unitPrice: null, Tickets: [] };
  const stats = buildSalesStats({
    lots: [lot("a", "A")],
    purchases: [
      legacy({ ...noLot, status: "pending", quantity: 2 }),
      legacy({ ...noLot, status: "refunded", quantity: 5 }),
    ],
  });
  assert.equal(stats.noLot, null);
  assert.equal(stats.totals.sold, 0);
  assert.equal(stats.totals.revenue, 0);
  assert.equal(stats.totals.pending, 2);
  assert.equal(byId(stats, "a").pending, 0);
});

test("cortesías: suman a cortesías e ingresos, no a vendidas ni a ninguna tanda", () => {
  const stats = buildSalesStats({
    lots: [lot("a", "A")],
    purchases: [
      courtesy(3, { Tickets: [ticket(null, "used"), ticket(), ticket()] }),
      courtesy(2),
      // Cortesía anulada: no cuenta para nada
      courtesy(7, { status: "refunded", Tickets: [ticket(null, "void"), ticket(null, "used")] }),
    ],
  });
  assert.deepEqual(stats.totals, {
    sold: 0, revenue: 0, courtesies: 5, admitted: 1, admittable: 5, available: 100, pending: 0,
  });
  assert.equal(stats.noLot, null);
  assert.equal(stats.roundingAdjustment, 0);
  assert.equal(stats.lots.length, 1);
  assert.equal(byId(stats, "a").sold, 0);
  assert.equal(byId(stats, "a").refunded, 0);
  assert.equal(byId(stats, "a").admitted, 0);
});

test("en pago, fallidas, devueltas y estados desconocidos", () => {
  const pack = { packSize: 2, discountPercent: 10 };
  const items = () => [line("a", 1, 100), line("a", 2, 90, pack), line("b", 3, 50)];
  const stats = buildSalesStats({
    lots: [lot("a", "A"), lot("b", "B")],
    purchases: [
      buy(items(), { status: "pending", Tickets: [] }),
      buy(items(), { status: "refunded", Tickets: [ticket("a", "used"), ticket("a", "void"), ticket("b", "void")] }),
      buy(items(), { status: "failed", Tickets: [ticket("a", "used")] }),
      buy(items(), { status: "otro", Tickets: [ticket("a", "used")] }),
    ],
  });
  assert.deepEqual(stats.totals, {
    sold: 0, revenue: 0, courtesies: 0, admitted: 0, admittable: 0, available: 200, pending: 6,
  });
  const a = byId(stats, "a");
  assert.equal(a.pending, 3);
  assert.equal(a.refunded, 3);
  assert.equal(a.sold, 0);
  assert.equal(a.revenue, 0);
  assert.equal(a.admitted, 0, "los ingresos de una devuelta no cuentan");
  assert.deepEqual(a.breakdown, [{ kind: "single", tickets: 0, revenue: 0 }], "sin filas de paquetes no vendidos");
  assert.equal(byId(stats, "b").pending, 3);
  assert.equal(byId(stats, "b").refunded, 3);
});

test("lote renombrado: nombre actual y «vendida como» sin repetir, ordenados; solo de compras vendidas", () => {
  const named = (lotName, extra) => buy([line("a", 1, 10, { lotName })], extra);
  const stats = buildSalesStats({
    lots: [lot("a", "Actual")],
    purchases: [
      named("Zeta"),
      named("Early"),
      named("Zeta"),
      named("Actual"),
      named("Solo pendiente", { status: "pending", Tickets: [] }),
      named("Solo devuelta", { status: "refunded", Tickets: [] }),
    ],
  });
  assert.equal(byId(stats, "a").name, "Actual");
  assert.deepEqual(byId(stats, "a").soldAs, ["Early", "Zeta"]);
  assert.equal(byId(stats, "a").sold, 4);
});

test("dos lotes con el mismo nombre quedan separados por lotId", () => {
  const stats = buildSalesStats({
    lots: [lot("a", "General"), lot("b", "General")],
    purchases: [
      buy([line("a", 2, 10, { lotName: "General" })]),
      buy([line("b", 5, 20, { lotName: "General" })]),
    ],
  });
  assert.deepEqual(stats.lots.map((l) => [l.lotId, l.name, l.sold, l.revenue]), [
    ["a", "General", 2, 20],
    ["b", "General", 5, 100],
  ]);
  assert.deepEqual(stats.lots.map((l) => l.soldAs), [[], []]);
});

test("lotes borrados: al final, por nombre, con el nombre guardado más reciente y sin cupo ni estado", () => {
  const at = (iso) => ({ createdAt: new Date(iso) });
  const sale = (lotId, lotName, extra) => buy([line(lotId, 1, 10, { lotName })], extra);
  // Los datos llegan de la más nueva a la más vieja (como en el endpoint)
  const purchases = [
    sale("x", "Zorro nuevo", at("2026-03-01T00:00:00Z")),
    sale("x", "Zorro viejo", at("2026-01-01T00:00:00Z")),
    sale("y", "Árbol", at("2026-02-01T00:00:00Z")),
    buy([line("a", 1, 10), line("x", 2, 9, { lotName: "Zorro nuevo", packSize: 2, discountPercent: 10 })]),
  ];
  for (const list of [purchases, [...purchases].reverse()]) {
    const stats = buildSalesStats({ lots: [lot("a", "Último alfabético ZZZ")], purchases: list });
    assert.deepEqual(stats.lots.map((l) => [l.lotId, l.name, l.deleted]), [
      ["a", "Último alfabético ZZZ", false],
      ["y", "Árbol", true],
      ["x", "Zorro nuevo", true],
    ]);
    const x = byId(stats, "x");
    assert.equal(x.position, null);
    assert.equal(x.status, null);
    assert.equal(x.quantity, null);
    assert.equal(x.available, null);
    assert.deepEqual(x.soldAs, ["Zorro viejo"]);
    assert.equal(x.sold, 4);
    assert.equal(x.revenue, 38);
    assert.deepEqual(x.breakdown, [
      { kind: "single", tickets: 2, revenue: 20 },
      { kind: "pack", packSize: 2, discountPercent: 10, packs: 1, tickets: 2, revenue: 18, offered: false },
    ]);
    assert.equal(stats.totals.available, 100, "un lote borrado no suma disponibles");
    assertInvariants(stats);
  }
});

test("lote borrado solo con compras en pago o devueltas aparece; solo con fallidas no", () => {
  const stats = buildSalesStats({
    lots: [],
    purchases: [
      buy([line("p", 2, 10, { lotName: "Pendiente" })], { status: "pending", Tickets: [] }),
      buy([line("r", 3, 10, { lotName: "Devuelta" })], { status: "refunded", Tickets: [] }),
      buy([line("f", 4, 10, { lotName: "Fallida" })], { status: "failed", Tickets: [] }),
      buy([line("n", 1, 10, { lotName: null })]),
    ],
  });
  assert.deepEqual(stats.lots.map((l) => [l.name, l.sold, l.pending, l.refunded]), [
    ["Devuelta", 0, 0, 3],
    ["Pendiente", 0, 2, 0],
    ["Sin nombre", 1, 0, 0],
  ]);
  assertInvariants(stats);
});

test("ingresos por tanda: usa Ticket.lotId y, si es nulo, el lote de la compra", () => {
  const stats = buildSalesStats({
    lots: [lot("a", "A"), lot("b", "B")],
    purchases: [
      buy([line("a", 2, 10), line("b", 2, 10)], {
        Tickets: [ticket("a", "used"), ticket("a"), ticket("b", "used"), ticket("b", "used")],
      }),
      legacy({ Tickets: [ticket(null, "used"), ticket(null)] }),
      // Una cortesía con lote (dato anómalo) tampoco suma ingresos a la tanda
      courtesy(1, { lotId: "a", Tickets: [ticket("a", "used")] }),
      // Lote borrado
      buy([line("x", 1, 10)], { Tickets: [ticket("x", "used")] }),
    ],
  });
  assert.equal(byId(stats, "a").admitted, 2);
  assert.equal(byId(stats, "b").admitted, 2);
  assert.equal(byId(stats, "x").admitted, 1);
  assert.equal(stats.totals.admitted, 6);
  assert.equal(stats.totals.admittable, 8);
});

test("compra completa sin Tickets no rompe el cálculo", () => {
  const stats = buildSalesStats({
    lots: [lot("a", "A")],
    purchases: [buy([line("a", 2, 10)], { Tickets: undefined })],
  });
  assert.equal(stats.totals.sold, 2);
  assert.equal(stats.totals.admittable, 0);
});

test("es una función pura: no modifica lotes, paquetes ni compras, y repetir da lo mismo", () => {
  const data = {
    lots: [lot("a", "A")],
    lockedIds: ["a"],
    packs: [{ lotId: "a", quantity: 2, discountPercent: 10 }],
    purchases: [buy([line("a", 2, 9, { packSize: 2, discountPercent: 10 })]), legacy(), courtesy(1)],
  };
  const copy = structuredClone(data);
  const first = buildSalesStats(data);
  assert.deepEqual(data, copy);
  assert.deepEqual(buildSalesStats(data), first);
});

test("invariantes de E-3 con datos mezclados generados (repetibles)", () => {
  // Generador determinista, sin Math.random: el fallo se puede reproducir
  let seed = 12345;
  const rand = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor(seed / 65536) % n;
  };
  const lots = [lot("a", "A"), lot("b", "B"), lot("c", "C")];
  const statuses = ["completed", "completed", "pending", "failed", "refunded"];
  for (let round = 0; round < 50; round++) {
    const purchases = [];
    let sold = 0;
    let revenue = 0;
    for (let i = 0; i < 30; i++) {
      const status = statuses[rand(statuses.length)];
      const kind = rand(10);
      let purchase;
      if (kind === 0) purchase = courtesy(1 + rand(3), { status });
      else if (kind === 1) {
        purchase = legacy({ status, lotId: null, quantity: 1 + rand(4), totalPrice: rand(100000) / 100 });
      } else {
        const items = Array.from({ length: 1 + rand(3) }, () => {
          const isPack = rand(2) === 0;
          const size = 2 + rand(3);
          return line(["a", "b", "c", "borrado"][rand(4)], isPack ? size * (1 + rand(2)) : 1 + rand(5), rand(1000000) / 100, isPack ? { packSize: size, discountPercent: [5, 7.5, 33.33][rand(3)] } : {});
        });
        purchase = buy(items, { status });
        if (rand(5) === 0) purchase.totalPrice = (cents(purchase.totalPrice) + rand(5)) / 100;
      }
      if (purchase.status === "completed" && !purchase.courtesy) {
        sold += purchase.quantity;
        revenue += cents(purchase.totalPrice);
      }
      purchases.push(purchase);
    }
    const stats = buildSalesStats({ lots, purchases });
    assert.equal(stats.totals.sold, sold, `vuelta ${round}`);
    assert.equal(cents(stats.totals.revenue), revenue, `vuelta ${round}`);
    assertInvariants(stats);
  }
});

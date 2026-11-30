// Cada punto de escritura de PLAN.md > P-4 deja los totalizadores iguales a la reconstrucción
// desde las compras (PC.08): frescura, idempotencia, atomicidad y oráculo. SQLite en memoria,
// pasarela mock. NO prueba concurrencia real ni bloqueos (eso es Postgres, PC.12)
const h = require("../testHelpers/buyersHarness");

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

const Event = require("../models/Event");
const Lot = require("../models/Lot");
const Purchase = require("../models/Purchase");
const PurchaseItem = require("../models/PurchaseItem");
const Ticket = require("../models/Ticket");
const Scan = require("../models/Scan");
const mock = require("../utils/payments/mock");
const { setProvider } = require("../utils/payments");
const { releaseExpiredPurchases } = require("../utils/purchases");
const { initSalesTotals, rebuildEvent } = require("../utils/salesTotals");
const { migrateEventsToLots } = require("../utils/migrateLots");
const { generateTicketCode } = require("../utils/ticketCode");

const { newEvent, newPack, item, checkout, hook, pay, assertFresh, snapshot, header, ok } = h;

before(h.start);
after(h.stop);

const left = async (lot) => (await Lot.findByPk(lot.id)).ticketsAvailable;
const statusOf = async (purchase) => (await Purchase.findByPk(purchase.id)).status;
const lineRow = async (event, lot, packSize = 0) =>
  (await snapshot(event)).find((r) => r.bucket.startsWith(`line:${lot.id}:${packSize}:`));
const admitRow = async (event, lot) => (await snapshot(event)).find((r) => r.bucket === `admit:${lot.id}`);

/** La operación no tiene que escribir nada: ni contadores ni `version` */
const assertUntouched = async (event, label, operation) => {
  const before = await snapshot(event);
  const result = await operation();
  assert.deepEqual(await snapshot(event), before, `${label}: no escribe totalizadores`);
  return result;
};

// Evento típico: dos lotes y un paquete de 4 al 10 %
const fixture = async () => {
  const event = await newEvent([["General", { price: 1000 }], ["VIP", { price: 3000 }]]);
  const [general, vip] = event.lots;
  const pack = await newPack(event, general, 4, 10);
  const cart = () => ({
    items: [item(general, 1), item(vip, 2)],
    packs: [{ packId: pack.id, count: 1 }],
  }); // 7 entradas: 1.000 + 6.000 + 3.600
  return { event, general, vip, pack, cart };
};

test("1. checkout: la compra queda en pago por lote y tipo de venta; si se rechaza no escribe nada", async () => {
  const { event, general, vip, cart } = await fixture();
  assert.deepEqual(await snapshot(event), []);
  await checkout(event, cart());

  await assertFresh(event, "checkout");
  assert.deepEqual(h.nonZero(await header(event)), {});
  assert.equal((await header(event)).version, 1);
  assert.deepEqual(h.nonZero(await lineRow(event, general)), { pendingTickets: 1 });
  assert.deepEqual(h.nonZero(await lineRow(event, general, 4)), { pendingTickets: 4 });
  assert.deepEqual(h.nonZero(await lineRow(event, vip)), { pendingTickets: 2 });
  assert.equal((await snapshot(event)).length, 4);

  // Una segunda compra suma sobre las mismas filas
  await checkout(event, cart());
  await assertFresh(event, "segundo checkout");
  assert.deepEqual(h.nonZero(await lineRow(event, general, 4)), { pendingTickets: 8 });
  assert.equal((await snapshot(event)).length, 4);

  // Sin cupo, tanda inválida o datos inválidos: no hay compra ni escritura
  await Lot.update({ ticketsAvailable: 0 }, { where: { id: vip.id } });
  await assertUntouched(event, "sin cupo", async () => {
    assert.equal((await h.checkoutRequest(event, { items: [item(vip, 1)] })).status, 400);
    assert.equal((await h.checkoutRequest(event, { items: [] })).status, 400);
    assert.equal((await h.checkoutRequest(event, { items: [item(general, 11)] })).status, 400);
  });
});

test("2. falla la pasarela al crear el pago: pending -> failed, cupo devuelto y totales en 0", async (t) => {
  const { event, general, vip, cart } = await fixture();
  t.after(() => setProvider(null));
  t.mock.method(console, "error", () => {});
  setProvider({ ...mock, createPayment: async () => { throw new Error("pasarela caída"); } });

  const res = await h.checkoutRequest(event, cart());
  assert.equal(res.status, 500);
  const [purchase] = await Purchase.findAll({ where: { eventId: event.id } });
  assert.equal(purchase.status, "failed");
  assert.deepEqual([await left(general), await left(vip)], [100, 100]);
  const stats = await assertFresh(event, "pasarela");
  assert.equal(stats.totals.pending, 0);
  assert.equal((await header(event)).version, 2, "alta y paso a rechazada");
  for (const row of await snapshot(event)) assert.deepEqual(h.nonZero(row), {}, row.bucket);
});

test("2 y 7. si el barrido venció la compra antes de que fallara la pasarela, no se libera dos veces", async (t) => {
  const { event, general, vip, cart } = await fixture();
  await checkout(event, cart()); // otra compra en pago, que no se tiene que tocar
  t.after(() => setProvider(null));
  t.mock.method(console, "error", () => {});
  let released;
  setProvider({
    ...mock,
    createPayment: async ({ purchase }) => {
      released = await h.expire(purchase);
      throw new Error("pasarela caída después del vencimiento");
    },
  });

  assert.equal((await h.checkoutRequest(event, cart())).status, 500);
  assert.equal(released, 1);
  assert.deepEqual([await left(general), await left(vip)], [95, 98], "queda reservada solo la otra compra");
  assert.equal((await header(event)).version, 3, "dos altas y un solo paso a rechazada");
  // El test cambió createdAt a mano: las fechas de las cubetas no se comparan
  const stats = await assertFresh(event, "vencida y pasarela", { dates: false });
  assert.equal(stats.totals.pending, 7);
});

test("3. webhook aprobado: pending -> completed; repetido o rechazado después no escribe", async () => {
  const { event, general, vip, cart } = await fixture();
  const purchase = await pay(event, cart());

  const stats = await assertFresh(event, "aprobado");
  assert.deepEqual(h.nonZero(await header(event)), { revenueCents: 1060000, admittableTickets: 7 });
  assert.deepEqual(h.nonZero(await lineRow(event, general)), { soldTickets: 1, soldCents: 100000 });
  assert.deepEqual(h.nonZero(await lineRow(event, general, 4)), { soldTickets: 4, soldCents: 360000 });
  assert.deepEqual(h.nonZero(await lineRow(event, vip)), { soldTickets: 2, soldCents: 600000 });
  assert.equal(stats.totals.sold, 7);
  assert.equal(stats.totals.pending, 0);

  for (const status of ["approved", "approved", "rejected", "pending"]) {
    await assertUntouched(event, `${status} sobre pagada`, () => hook(purchase, status));
  }
  assert.equal(await Ticket.count({ where: { purchaseId: purchase.id } }), 7);
});

test("3. monto distinto, aviso inválido o compra desconocida: sin escritura", async (t) => {
  const { event, cart } = await fixture();
  const purchase = await checkout(event, cart());
  t.after(() => setProvider(null));
  t.mock.method(console, "error", () => {});
  setProvider({
    ...mock,
    resolveWebhook: async (req) => ({ ...(await mock.resolveWebhook(req)), amount: 1, currency: "ARS" }),
  });
  await assertUntouched(event, "monto distinto", () => hook(purchase, "approved"));
  assert.equal(await statusOf(purchase), "pending");
  setProvider(null);
  await assertUntouched(event, "aviso inválido", async () => {
    assert.equal((await h.hookRequest(purchase, "cualquiera")).status, 400);
    assert.equal((await h.hookRequest({ paymentGatewayId: "mock_no-existe" }, "approved")).status, 404);
  });
  await assertFresh(event, "sigue en pago");
});

test("4 y 7. vencimiento y pago tardío con cupo: pending -> failed -> completed, una vez cada uno", async () => {
  const { event, general, cart } = await fixture();
  const purchase = await checkout(event, cart());

  assert.equal(await h.expire(purchase), 1);
  assert.equal(await left(general), 100);
  let stats = await assertFresh(event, "vencida", { dates: false });
  assert.equal(stats.totals.pending, 0);
  await assertUntouched(event, "barrido repetido", async () => {
    assert.equal(await releaseExpiredPurchases(), 0);
    await hook(purchase, "rejected");
    await hook(purchase, "refunded");
  });
  assert.equal(await left(general), 100, "no se libera dos veces");

  await hook(purchase, "approved");
  stats = await assertFresh(event, "pago tardío", { dates: false });
  assert.equal(stats.totals.sold, 7);
  assert.equal(stats.totals.revenue, 10600);
  assert.equal(await left(general), 95);
  await assertUntouched(event, "pago tardío repetido", () => hook(purchase, "approved"));
});

test("4. pago tardío sin cupo: la compra sigue rechazada y los totales no cambian", async (t) => {
  const { event, general, vip, cart } = await fixture();
  const purchase = await checkout(event, cart());
  await h.expire(purchase);
  await Lot.update({ ticketsAvailable: 0 }, { where: { id: vip.id } });
  t.mock.method(console, "error", () => {});
  await assertUntouched(event, "sin cupo", async () => {
    await hook(purchase, "approved");
    await hook(purchase, "approved");
  });
  assert.equal(await statusOf(purchase), "failed");
  assert.equal(await left(general), 100, "no quedan reservas a medias");
  assert.equal(await Ticket.count({ where: { purchaseId: purchase.id } }), 0);
  await Lot.update({ ticketsAvailable: 100 }, { where: { id: vip.id } });
  await assertFresh(event, "sin cupo", { dates: false });
});

test("5. webhook rechazado o devuelto sobre una compra en pago: pending -> failed; luego se puede aprobar", async () => {
  const { event, cart } = await fixture();
  const first = await checkout(event, cart());
  const second = await checkout(event, cart());
  await hook(first, "rejected");
  await assertFresh(event, "rechazada");
  await hook(second, "refunded");
  const stats = await assertFresh(event, "devuelta sin cobrar");
  assert.equal(stats.totals.pending, 0);
  assert.equal(stats.lots.reduce((s, l) => s + l.refunded, 0), 0, "no cuenta como devuelta");
  await assertUntouched(event, "rechazo repetido", async () => {
    await hook(first, "rejected");
    await hook(second, "refunded");
  });
  await hook(first, "approved"); // aprobación posterior al rechazo
  await assertFresh(event, "aprobada tras rechazo");
});

test("6 y 8. devolución de la pasarela y anulación del panel, con ingresos; repetidas no restan dos veces", async (t) => {
  const { event, general, vip, cart } = await fixture();
  t.mock.method(console, "error", () => {});
  const byGateway = await pay(event, cart());
  const byPanel = await pay(event, cart());
  const kept = await pay(event, cart());
  for (const purchase of [byGateway, byPanel, kept]) {
    const [g] = await h.codesOf(purchase, { lotId: general.id });
    const [v] = await h.codesOf(purchase, { lotId: vip.id });
    assert.equal(await h.scan(event, g), "admitted");
    assert.equal(await h.scan(event, v), "admitted");
  }
  await assertFresh(event, "ingresos");

  await hook(byGateway, "refunded");
  let stats = await assertFresh(event, "devolución de la pasarela");
  assert.equal(stats.totals.admitted, 4);
  assert.equal(stats.totals.sold, 14);

  ok(await h.voidRequest(event, byPanel));
  stats = await assertFresh(event, "anulación del panel");
  assert.equal(stats.totals.admitted, 2);
  assert.equal(stats.totals.sold, 7);
  assert.equal(stats.lots.reduce((s, l) => s + l.refunded, 0), 14);
  assert.deepEqual(h.nonZero(await admitRow(event, general)), { admittedTickets: 1 });

  await assertUntouched(event, "repetidas", async () => {
    await hook(byGateway, "refunded");
    await hook(byGateway, "approved");
    await hook(byPanel, "refunded");
    assert.equal((await h.voidRequest(event, byPanel)).status, 400);
    assert.equal((await h.voidRequest(event, byPanel)).status, 400);
    assert.equal((await h.voidRequest(event, byGateway)).status, 400);
    assert.equal(await h.scan(event, (await h.codesOf(byPanel))[0]), "duplicate");
    assert.equal(await h.scan(event, (await h.codesOf(byPanel, { status: "void" }))[0]), "void");
  });
});

test("8. anulaciones rechazadas (en pago, rechazada, de otro evento, sin motivo) no escriben", async () => {
  const { event, cart } = await fixture();
  const other = await newEvent();
  const pending = await checkout(event, cart());
  const paid = await pay(event, cart());
  await assertUntouched(event, "rechazadas", async () => {
    assert.equal((await h.voidRequest(event, pending)).status, 400);
    assert.equal((await h.voidRequest(other, paid)).status, 404);
    assert.equal((await h.as("admin", "POST", `/api/purchases/event/${event.id}/${paid.id}/void`, {})).status, 400);
    assert.equal((await h.voidRequest(event, paid, "orgA")).status, 403);
  });
  assert.deepEqual(await snapshot(other), []);
});

test("9 y 10. cortesías: alta, ingresos y anulación (una sola vez); editar los datos no escribe", async () => {
  const { event, general } = await fixture();
  const first = await h.courtesy(event, 3);
  let stats = await assertFresh(event, "primera cortesía (sin compras antes)");
  assert.deepEqual(h.nonZero(await header(event)), { courtesyTickets: 3, admittableTickets: 3 });
  assert.equal(stats.totals.sold, 0);
  const second = await h.courtesy(event, 2);
  await pay(event, { items: [item(general, 1)] });
  assert.equal(await h.scan(event, first.Tickets[0].code), "admitted");
  stats = await assertFresh(event, "cortesía con ingreso");
  assert.equal(stats.totals.courtesies, 5);
  assert.equal(stats.totals.admitted, 1);
  assert.equal((await snapshot(event)).filter((r) => r.kind === "admit").length, 0, "sin cubeta de tanda");

  await assertUntouched(event, "editar cortesía", async () => {
    ok(await h.as("admin", "PUT", `/api/courtesies/event/${event.id}/${second.id}`, { name: "Otra" }));
  });

  ok(await h.voidCourtesyRequest(event, first));
  stats = await assertFresh(event, "cortesía anulada");
  assert.equal(stats.totals.courtesies, 2);
  assert.equal(stats.totals.admitted, 0);
  assert.equal(stats.totals.admittable, 3);
  await assertUntouched(event, "doble anulación", async () => {
    assert.equal((await h.voidCourtesyRequest(event, first)).status, 409);
    assert.equal(await h.scan(event, first.Tickets[1].code), "void");
  });

  await assertUntouched(event, "cortesía inválida", async () => {
    const bad = await h.as("admin", "POST", `/api/courtesies/event/${event.id}`, { name: "x", email: "x@t.com", quantity: 0 });
    assert.equal(bad.status, 400);
  });
});

test("10. anular una cortesía por la ruta de anulación de compras también resta una sola vez", async () => {
  const { event } = await fixture();
  const gift = await h.courtesy(event, 4);
  ok(await h.voidRequest(event, gift));
  await assertFresh(event, "anulada desde compradores");
  await assertUntouched(event, "después", async () => {
    assert.equal((await h.voidCourtesyRequest(event, gift)).status, 409);
  });
});

test("11. ingreso online: suma una vez; mismo código otra vez, desde otro dispositivo o reenviado no suma", async () => {
  const { event, general, vip, cart } = await fixture();
  const purchase = await pay(event, cart());
  const [g1] = await h.codesOf(purchase, { lotId: general.id });
  const first = h.scanOf(g1);

  assert.deepEqual(await h.sync(event, [first], "puerta-1"), ["admitted"]);
  await assertFresh(event, "ingreso");
  assert.deepEqual(h.nonZero(await admitRow(event, general)), { admittedTickets: 1 });
  assert.equal((await header(event)).admittedTickets, 1);
  assert.equal(await admitRow(event, vip), undefined);

  const other = await newEvent();
  await assertUntouched(event, "repeticiones", async () => {
    assert.deepEqual(await h.sync(event, [first], "puerta-1"), ["admitted"], "reenvío del mismo escaneo");
    assert.deepEqual(await h.sync(event, [first], "puerta-2"), ["admitted"]);
    assert.equal(await h.scan(event, g1, "puerta-1"), "duplicate");
    assert.equal(await h.scan(event, g1, "puerta-2"), "duplicate");
    assert.equal(await h.scan(event, "ZZZZZ-ZZZZZ"), "invalid");
    assert.equal(await h.scan(event, "basura"), "invalid");
    assert.equal(await h.scan(other, g1), "invalid", "código de otro evento");
    assert.deepEqual(await h.sync(other, [first]), ["invalid"], "id de escaneo de otro evento");
  });
  assert.deepEqual(await snapshot(other), []);
});

test("11. sync offline: lote con códigos repetidos, escaneo duplicado en el mismo pedido y fechas pasadas", async () => {
  const { event, general, vip, cart } = await fixture();
  const a = await pay(event, cart());
  const b = await pay(event, cart());
  const gift = await h.courtesy(event, 2);
  const voided = await pay(event, { items: [item(general, 1)] });
  ok(await h.voidRequest(event, voided));
  const [g1, g2] = await h.codesOf(a, { lotId: general.id });
  const [v1] = await h.codesOf(b, { lotId: vip.id });
  const [dead] = await h.codesOf(voided);
  const old = (code, minutes) =>
    h.scanOf(code, { scannedAt: new Date(Date.now() - minutes * 60000).toISOString() });
  const repeated = old(g1, 50);
  const batch = [
    repeated, repeated, old(g1, 40), old(g2.toLowerCase().replace("-", ""), 30), old(v1, 20),
    old(gift.Tickets[0].code, 10), old(dead, 5), old("ZZZZZ-ZZZZZ", 4),
  ];
  const expected = ["admitted", "admitted", "duplicate", "admitted", "admitted", "admitted", "void", "invalid"];
  assert.deepEqual(await h.sync(event, batch), expected);

  const stats = await assertFresh(event, "sync offline");
  assert.equal(stats.totals.admitted, 4);
  assert.deepEqual(h.nonZero(await admitRow(event, general)), { admittedTickets: 2 });
  assert.deepEqual(h.nonZero(await admitRow(event, vip)), { admittedTickets: 1 });

  await assertUntouched(event, "mismo lote reenviado y desde otro dispositivo", async () => {
    await h.sync(event, batch);
    const again = await h.sync(event, [old(g1, 1), old(g2, 1), old(v1, 1)], "puerta-2");
    assert.deepEqual(again, ["duplicate", "duplicate", "duplicate"]);
  });
});

test("11. entradas y compras viejas (sin lote en la entrada, sin líneas) cuentan igual que la reconstrucción", async () => {
  const event = await newEvent();
  const [general] = event.lots;
  const seed = async (data) => {
    const purchase = await Purchase.create({
      eventId: event.id, buyerName: "Viejo", buyerEmail: "viejo@test.com", status: "completed",
      quantity: 2, totalPrice: 100, ...data,
    });
    const tickets = await Ticket.bulkCreate(
      [1, 2].map(() => ({ eventId: event.id, purchaseId: purchase.id, code: generateTicketCode() }))
    );
    return { purchase, codes: tickets.map((t) => t.code) };
  };
  const withLot = await seed({ lotId: general.id, lotName: "General", unitPrice: 50 });
  const noLot = await seed({});
  await rebuildEvent(event.id, { repair: true, report: false });

  assert.equal(await h.scan(event, withLot.codes[0]), "admitted");
  assert.equal(await h.scan(event, noLot.codes[0]), "admitted");
  await assertFresh(event, "ingresos viejos");
  assert.deepEqual(h.nonZero(await admitRow(event, general)), { admittedTickets: 1 });
  assert.equal((await header(event)).admittedTickets, 2);

  ok(await h.voidRequest(event, noLot.purchase));
  ok(await h.voidRequest(event, withLot.purchase));
  const stats = await assertFresh(event, "viejas anuladas");
  assert.equal(stats.noLot, null);
  assert.equal(stats.totals.admitted, 0);
});

test("12. migrateEventsToLots recalcula las compras que cambian de lote, con o sin totalizadores previos", async () => {
  const legacyEvent = async () => {
    const event = await Event.create({
      title: "Viejo", description: "x", date: new Date(Date.now() + 86400000), location: "x",
      userId: h.users.admin.id, ticketPrice: 33.33, ticketsAvailable: 10,
    });
    for (const [i, status] of ["completed", "completed", "pending", "failed", "refunded"].entries()) {
      const purchase = await Purchase.create({
        eventId: event.id, buyerName: "V", buyerEmail: "v@test.com", status, quantity: 3, totalPrice: 100,
        createdAt: new Date(Date.UTC(2026, 0, i + 1)),
      });
      if (status !== "completed") continue;
      await Ticket.bulkCreate(
        [1, 2, 3].map((k) => ({
          eventId: event.id, purchaseId: purchase.id, code: generateTicketCode(), status: k === 1 ? "used" : "valid",
        }))
      );
    }
    return event;
  };
  const withTotals = await legacyEvent();
  const withoutTotals = await legacyEvent();
  await rebuildEvent(withTotals.id, { repair: true, report: false });
  assert.equal((await header(withTotals)).noLotTickets, 6);

  assert.equal(await migrateEventsToLots(), 2);
  for (const event of [withTotals, withoutTotals]) {
    const stats = await assertFresh(event, "migrado");
    assert.equal(stats.noLot, null);
    assert.equal(stats.lots.length, 1);
    assert.deepEqual(
      [stats.lots[0].sold, stats.lots[0].pending, stats.lots[0].refunded, stats.lots[0].admitted],
      [6, 3, 3, 2]
    );
    assert.equal(stats.totals.revenue, 200);
    assert.equal((await header(event)).noLotTickets, 0);
  }
  assert.equal(await migrateEventsToLots(), 0);
  assert.equal(await initSalesTotals(), 0);
});

test("lo que no cambia números no escribe: lotes, paquetes, tandas, evento y reenvíos", async () => {
  const { event, general, vip, pack, cart } = await fixture();
  const purchase = await pay(event, cart());
  await checkout(event, cart());
  const base = `/api/events/${event.id}`;
  await assertUntouched(event, "ediciones", async () => {
    ok(await h.as("admin", "PUT", `${base}/lots/${general.id}`, { name: "Renombrado", price: 5, quantity: 200 }));
    ok(await h.as("admin", "PUT", `${base}/lots/${vip.id}`, { soldOut: true, afterPrevious: true }));
    ok(await h.as("admin", "POST", `${base}/lots`, { name: "Nuevo", price: 1, quantity: 1 }), 201);
    const lots = await Lot.findAll({ where: { eventId: event.id } });
    ok(await h.as("admin", "PUT", `${base}/lots-order`, { order: lots.map((l) => l.id).reverse() }));
    ok(await h.as("admin", "PUT", `${base}/packs/${pack.id}`, { discountPercent: 25 }));
    ok(await h.as("admin", "DELETE", `${base}/packs/${pack.id}`));
    ok(await h.as("admin", "DELETE", `${base}/lots/${vip.id}`)); // vendido solo en carrito (DE-6)
    ok(await h.as("admin", "PUT", base, { title: "Otro título" }));
    await h.as("admin", "POST", `/api/purchases/event/${event.id}/${purchase.id}/resend`);
    ok(await h.as("admin", "DELETE", base)); // con compras: se cancela, no se borra
  });
  // El lote borrado sigue apareciendo y los números coinciden
  const stats = await assertFresh(event, "tras las ediciones");
  assert.equal(stats.lots.find((l) => l.lotId === vip.id).deleted, true);
});

test("la compra de un lote borrado mientras estaba en pago se aprueba y se anula sin descuadrar", async () => {
  const { event, general, vip } = await fixture();
  const purchase = await checkout(event, { items: [item(general, 1), item(vip, 2)] });
  ok(await h.as("admin", "DELETE", `/api/events/${event.id}/lots/${vip.id}`));
  await hook(purchase, "approved");
  await assertFresh(event, "aprobada con lote borrado");
  const [code] = await h.codesOf(purchase, { lotId: vip.id });
  assert.equal(await h.scan(event, code), "admitted");
  await assertFresh(event, "ingreso en lote borrado");
  ok(await h.voidRequest(event, purchase));
  await assertFresh(event, "anulada con lote borrado");
});

// ---------------------------------------------------------------------------------------
// Atomicidad: si no se pueden escribir los totalizadores, no queda nada a medias
// ---------------------------------------------------------------------------------------

/** Hace fallar el upsert de las cubetas que empiezan con `prefix` */
const breakTotals = (t, prefix = "") => {
  const real = h.sequelize.query;
  t.mock.method(h.sequelize, "query", function (sql, options) {
    if (typeof sql === "string" && sql.startsWith('INSERT INTO "SalesTotals"') && options.bind[2].startsWith(prefix)) {
      return Promise.reject(new Error("fallo simulado en los totalizadores"));
    }
    return real.apply(this, arguments);
  });
  return () => h.sequelize.query.mock.restore();
};

test("atomicidad: checkout, pago, vencimiento y anulaciones se revierten enteros", async (t) => {
  const { event, general, vip, cart } = await fixture();
  const pending = await checkout(event, cart());
  const paid = await pay(event, cart());
  const stock = async () => [await left(general), await left(vip)];
  const initialStock = await stock();
  const initial = await snapshot(event);
  t.mock.method(console, "error", () => {});
  // Falla en una cubeta de línea: la cabecera ya se escribió y también se tiene que revertir
  let restore = breakTotals(t, "line:");

  assert.equal((await h.checkoutRequest(event, cart())).status, 500);
  assert.equal(await Purchase.count({ where: { eventId: event.id } }), 2, "checkout: sin compra");
  assert.equal(await PurchaseItem.count({ where: { purchaseId: pending.id } }), 3);

  assert.equal((await h.hookRequest(pending, "approved")).status, 500, "la pasarela reintenta");
  assert.equal(await statusOf(pending), "pending");
  assert.equal(await Ticket.count({ where: { purchaseId: pending.id } }), 0);

  assert.equal((await h.hookRequest(pending, "rejected")).status, 500);
  assert.equal(await statusOf(pending), "pending");

  assert.equal((await h.hookRequest(paid, "refunded")).status, 500);
  assert.equal((await h.voidRequest(event, paid)).status, 500);
  assert.equal(await statusOf(paid), "completed");
  assert.equal(await Ticket.count({ where: { purchaseId: paid.id, status: "valid" } }), 7);

  await assert.rejects(h.expire(pending), /fallo simulado/);
  assert.equal(await statusOf(pending), "pending");
  assert.deepEqual(await stock(), initialStock);
  assert.deepEqual(await snapshot(event), initial);

  restore();
  // El barrido es global: puede liberar además compras viejas de otros tests
  assert.ok((await releaseExpiredPurchases()) >= 1);
  assert.equal(await statusOf(pending), "failed", "el próximo barrido la libera");
  await hook(paid, "refunded");
  await hook(pending, "approved");
  await assertFresh(event, "reintentos", { dates: false });
});

test("atomicidad: cortesías y escaneos se revierten enteros y el reintento suma una vez", async (t) => {
  const { event, general, cart } = await fixture();
  const gift = await h.courtesy(event, 2);
  const paid = await pay(event, cart());
  const [code] = await h.codesOf(paid, { lotId: general.id });
  const initial = await snapshot(event);
  t.mock.method(console, "error", () => {});
  let restore = breakTotals(t);

  const create = await h.as("admin", "POST", `/api/courtesies/event/${event.id}`, {
    name: "x", email: "x@t.com", quantity: 1,
  });
  assert.equal(create.status, 500);
  assert.equal(await Purchase.count({ where: { eventId: event.id } }), 2);
  assert.equal((await h.voidCourtesyRequest(event, gift)).status, 500);
  assert.equal(await statusOf(gift), "completed");
  restore();

  restore = breakTotals(t, "admit:");
  const scan = h.scanOf(code);
  assert.equal((await h.syncRequest(event, [scan])).status, 500);
  assert.equal((await Ticket.findOne({ where: { code } })).status, "valid");
  assert.equal(await Scan.count({ where: { id: scan.id } }), 0);
  assert.deepEqual(await snapshot(event), initial);
  restore();

  assert.deepEqual(await h.sync(event, [scan]), ["admitted"]);
  await assertFresh(event, "reintento del escaneo");
  assert.equal((await header(event)).admittedTickets, 1);
});

// ---------------------------------------------------------------------------------------
// Oráculo: secuencias variadas (repetibles), incremental = reconstrucción = buildSalesStats
// ---------------------------------------------------------------------------------------

for (const seed of [7, 2026, 99991]) {
  test(`oráculo: secuencia variada de operaciones (semilla ${seed})`, async (t) => {
    t.mock.method(console, "error", () => {});
    let state = seed;
    const rand = (max) => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return Math.floor(state / 65536) % max;
    };
    const pick = (list) => list[rand(list.length)];

    const event = await newEvent([
      ["General", { price: 3333, quantity: 500 }],
      ["VIP", { price: 33.33, quantity: 500 }],
      ["Última", { price: 999.99, quantity: 500 }],
    ]);
    const [a, b, c] = event.lots;
    const packs = [await newPack(event, a, 3, 7), await newPack(event, b, 2, 33.33), await newPack(event, c, 4, 0.01)];
    const purchases = [];
    const gifts = [];
    const done = {};

    const operations = {
      checkout: async () => {
        const body = { items: [], packs: [] };
        for (let i = rand(3); i >= 0; i--) body.items.push(item(pick(event.lots), 1 + rand(2)));
        if (rand(2)) body.packs.push({ packId: pick(packs).id, count: 1 });
        purchases.push(await checkout(event, body));
      },
      approve: async () => purchases.length && hook(pick(purchases), "approved"),
      reject: async () => purchases.length && hook(pick(purchases), "rejected"),
      refund: async () => purchases.length && hook(pick(purchases), "refunded"),
      expire: async () => purchases.length && h.expire(pick(purchases)),
      panelVoid: async () => purchases.length && h.voidRequest(event, pick(purchases)),
      courtesy: async () => gifts.push(await h.courtesy(event, 1 + rand(3))),
      voidCourtesy: async () => gifts.length && h.voidCourtesyRequest(event, pick(gifts)),
      scan: async () => {
        const tickets = await Ticket.findAll({ where: { eventId: event.id }, order: [["code", "ASC"]] });
        if (!tickets.length) return;
        await h.sync(event, [h.scanOf(pick(tickets).code), h.scanOf(pick(tickets).code)], `puerta-${rand(3)}`);
      },
      rename: async () =>
        ok(await h.as("admin", "PUT", `/api/events/${event.id}/lots/${a.id}`, { name: `General ${rand(3)}` })),
    };
    const weighted = [
      "checkout", "checkout", "checkout", "checkout", "approve", "approve", "approve", "approve", "reject",
      "refund", "expire", "panelVoid", "courtesy", "voidCourtesy", "scan", "scan", "scan", "rename",
    ];

    for (let step = 1; step <= 140; step++) {
      const name = pick(weighted);
      done[name] = (done[name] || 0) + 1;
      await operations[name]();
      if (step % 20 === 0) await assertFresh(event, `paso ${step} (${name})`, { dates: false });
    }
    assert.ok(Object.keys(done).length >= 9, JSON.stringify(done));
    const stats = await assertFresh(event, "final", { dates: false });
    assert.ok(stats.totals.sold > 0 && stats.totals.admitted > 0, JSON.stringify(stats.totals));

    // Reconstruir desde cero (sin filas) da los mismos contadores que el incremental
    const meaningful = async () =>
      (await snapshot(event))
        .filter((r) => Object.keys(h.nonZero(r)).length)
        .map(({ bucket, version, lastSaleAt, ...counters }) => ({ bucket, ...counters }));
    const incremental = await meaningful();
    const SalesTotal = require("../models/SalesTotal");
    await SalesTotal.destroy({ where: { eventId: event.id } });
    await rebuildEvent(event.id, { repair: true, report: false });
    assert.deepEqual(await meaningful(), incremental);
    await assertFresh(event, "reconstruido");
  });
}

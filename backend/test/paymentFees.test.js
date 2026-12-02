// Detalle de cobro: comisión de Mercado Pago, impuestos retenidos y neto de cada pago
process.env.DATABASE_URL = "sqlite::memory:";
process.env.JWT_SECRET = "test-secret";
process.env.NODE_ENV = "test";
process.env.RESEND_API_KEY = ""; // Email inactivo
process.env.PAYMENT_ACCOUNTS_KEY = "clave-de-prueba-para-cifrar";
process.env.PAYMENT_PROVIDER = "mercadopago";
process.env.BACKEND_URL = "https://api.ticketera.test";

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");

const app = require("../server");
const { sequelize } = require("../config/database");
const User = require("../models/User");
const Event = require("../models/Event");
const Lot = require("../models/Lot");
const Purchase = require("../models/Purchase");
const Ticket = require("../models/Ticket");
const PaymentAccount = require("../models/PaymentAccount");
const PaymentFee = require("../models/PaymentFee");
const { encrypt } = require("../utils/secrets");
const { mercadoPagoBreakdown, taxLabel } = require("../utils/paymentFees");

const TOKEN = "APP_USR-cuenta-fees-1111111111";

let server, baseUrl, event, otherEvent, account, admin, organizer, outsider;
let seq = 0;

const realFetch = globalThis.fetch;
let mpHandler;
const mpCalls = [];

// Pago aprobado de Mercado Pago con comisión, IIBB y neto, como lo devuelve /v1/payments/:id
const mpPayment = (gatewayId, over = {}) => ({
  id: 9001,
  status: "approved",
  external_reference: gatewayId,
  transaction_amount: 10000,
  currency_id: "ARS",
  payment_method_id: "visa",
  payment_type_id: "credit_card",
  installments: 1,
  fee_details: [{ type: "mercadopago_fee", amount: 761.09, fee_payer: "collector" }],
  charges_details: [
    { name: "mercadopago_fee", type: "fee", accounts: { from: "collector", to: "mp" }, amounts: { original: 761.09, refunded: 0 } },
    { name: "tax_withholding_iibb_caba", type: "tax", accounts: { from: "collector", to: "mp" }, amounts: { original: 150, refunded: 0 } },
  ],
  transaction_details: { net_received_amount: 9088.91, total_paid_amount: 10000 },
  money_release_date: "2026-12-02T10:00:00.000-03:00",
  ...over,
});

const sign = (user) => jwt.sign({ id: user.id, v: user.tokenVersion }, process.env.JWT_SECRET);

const call = async (method, path, user, body) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(user ? { Authorization: `Bearer ${sign(user)}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

const webhook = () =>
  call("POST", `/api/purchases/webhook?type=payment&data.id=9001&acc=${account.id}`, null, {});

const makePurchase = async ({ status = "pending", totalPrice = 10000, onEvent = event, courtesy = false, accountId } = {}) => {
  seq += 1;
  return Purchase.create({
    eventId: onEvent.id,
    lotId: onEvent.lot.id,
    lotName: "General",
    unitPrice: totalPrice,
    buyerEmail: "comprador@test.com",
    buyerName: "Comprador",
    quantity: 1,
    totalPrice,
    status,
    courtesy,
    paymentGatewayId: `compra-fee-${seq}`,
    paymentAccountId: accountId === undefined ? account.id : accountId,
  });
};

const newEvent = async (organizerId) => {
  const e = await Event.create({
    title: `Evento ${organizerId ? "org" : "admin"} ${Math.random()}`,
    description: "Prueba",
    date: new Date(Date.now() + 86400000),
    location: "Salón",
    userId: admin.id,
    organizerId,
  });
  e.lot = await Lot.create({ eventId: e.id, name: "General", price: 10000, quantity: 100, ticketsAvailable: 100 });
  return e;
};

before(async () => {
  await sequelize.sync({ force: true });
  admin = await User.create({ name: "Admin", email: "admin@test.com", password: "secret123", role: "admin" });
  organizer = await User.create({ name: "Org", email: "org@test.com", password: "secret123", role: "organizer" });
  outsider = await User.create({ name: "Otro", email: "otro@test.com", password: "secret123", role: "organizer" });
  event = await newEvent(organizer.id);
  otherEvent = await newEvent(outsider.id);
  account = await PaymentAccount.create({ name: "Cuenta", accessToken: encrypt(TOKEN), tokenHint: "1111", eventId: event.id });

  globalThis.fetch = async (url, options = {}) => {
    if (!String(url).startsWith("https://api.mercadopago.com")) return realFetch(url, options);
    mpCalls.push(String(url));
    const { status = 200, body } = await mpHandler(String(url), options);
    return new Response(JSON.stringify(body), { status });
  };
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(async () => {
  await PaymentFee.destroy({ where: {} });
  await Ticket.destroy({ where: {} });
  await Purchase.destroy({ where: {} });
  mpCalls.length = 0;
});

after(async () => {
  globalThis.fetch = realFetch;
  server.close();
  await sequelize.close();
});

// ---------- Desglose (función pura) ----------

test("desglose: comisión, Ingresos Brutos con nombre y neto que cierra", () => {
  const b = mercadoPagoBreakdown(mpPayment("x"));
  assert.equal(b.grossAmount, 10000);
  assert.equal(b.gatewayFee, 761.09);
  assert.equal(b.financingFee, 0);
  assert.equal(b.taxes, 150);
  assert.equal(b.netAmount, 9088.91);
  assert.equal(b.paymentId, "9001");
  assert.equal(b.paymentMethod, "visa credit_card");
  assert.deepEqual(b.details.map((d) => [d.label, d.amount]), [
    ["Comisión de Mercado Pago", 761.09],
    ["Ingresos Brutos", 150],
  ]);
});

test("desglose: lo que no tiene nombre queda como «Otros descuentos» y la suma cierra con el neto", () => {
  const b = mercadoPagoBreakdown(mpPayment("x", { charges_details: undefined }));
  assert.equal(b.taxes, 150);
  assert.deepEqual(b.details.at(-1), { label: "Otros descuentos", name: "unexplained", amount: 150 });
});

test("desglose: cuotas que absorbe el vendedor cuentan; las que paga el comprador no", () => {
  const b = mercadoPagoBreakdown(mpPayment("x", {
    fee_details: [
      { type: "mercadopago_fee", amount: 761.09, fee_payer: "collector" },
      { type: "financing_fee", amount: 500, fee_payer: "collector" },
      { type: "financing_fee", amount: 900, fee_payer: "payer" },
    ],
    charges_details: [],
    transaction_details: { net_received_amount: 8738.91 },
  }));
  assert.equal(b.financingFee, 500);
  assert.equal(b.taxes, 0);
  assert.equal(b.netAmount, 8738.91);
});

test("desglose: impuestos que no cierran con el neto se reemplazan por la diferencia", () => {
  const b = mercadoPagoBreakdown(mpPayment("x", {
    charges_details: [{ name: "tax_withholding_iibb", type: "tax", accounts: { from: "collector" }, amounts: { original: 5000 } }],
  }));
  assert.equal(b.taxes, 150);
  assert.equal(b.details.find((d) => d.name === "tax_withholding_iibb"), undefined);
});

test("desglose: un pago no aprobado no tiene detalle", () => {
  assert.equal(mercadoPagoBreakdown(mpPayment("x", { status: "pending" })), null);
  assert.equal(mercadoPagoBreakdown(null), null);
});

// Respuesta real de Mercado Pago (2026-11-30, cuenta en Buenos Aires, dinero en cuenta),
// sin datos del comprador: comisión 6,60 % + IVA y SIRTAC de no inscripto al 3 %
const REAL_PAYMENT = {
  id: 192604641002,
  status: "approved",
  transaction_amount: 22000,
  currency_id: "ARS",
  payment_method_id: "account_money",
  payment_type_id: "account_money",
  installments: 1,
  taxes_amount: 0,
  fee_details: [{ amount: 1757.07, fee_payer: "collector", type: "mercadopago_fee" }],
  charges_details: [
    {
      accounts: { from: "collector", to: "mp" }, amounts: { original: 1757.07, refunded: 0 }, base_amount: 22000,
      metadata: { reason: "AR-B_increment", source_detail: "processing_fee_charge" },
      name: "mercadopago_fee", rate: 7.986695, type: "fee",
    },
    {
      accounts: { from: "collector", to: "mp" }, amounts: { original: 660, refunded: 0 }, base_amount: 22000,
      metadata: { mov_detail: "tax_withholding_sirtac_noinsc", mov_financial_entity: "buenos_aires", source_detail: "sirtac_charge" },
      name: "tax_withholding_sirtac_noinsc-buenos_aires", rate: 3, type: "tax",
    },
  ],
  transaction_details: { net_received_amount: 19582.93, total_paid_amount: 22000 },
  money_release_date: "2026-11-30T21:00:57.000-04:00",
};

test("desglose de un pago real: comisión, SIRTAC de no inscripto y neto exacto", () => {
  const b = mercadoPagoBreakdown(REAL_PAYMENT);
  assert.equal(b.grossAmount, 22000);
  assert.equal(b.gatewayFee, 1757.07);
  assert.equal(b.taxes, 660);
  assert.equal(b.netAmount, 19582.93);
  assert.deepEqual(b.details.map((d) => [d.label, d.amount]), [
    ["Comisión de Mercado Pago", 1757.07],
    ["Ingresos Brutos (SIRTAC · no inscripto · Buenos Aires)", 660],
  ]);
  assert.ok(!b.details.some((d) => d.name === "unexplained"), "todo tiene nombre: no queda «Otros descuentos»");
});

test("nombres de impuestos en castellano", () => {
  assert.equal(taxLabel("tax_withholding_iibb_caba"), "Ingresos Brutos");
  assert.equal(taxLabel("withholding_sirtac"), "Ingresos Brutos (SIRTAC)");
  assert.equal(taxLabel("tax_withholding_sirtac_noinsc-buenos_aires"), "Ingresos Brutos (SIRTAC · no inscripto · Buenos Aires)");
  assert.equal(taxLabel("tax_withholding_sirtac-cordoba"), "Ingresos Brutos (SIRTAC · Cordoba)");
  assert.equal(taxLabel("sircreb"), "Ingresos Brutos (SIRCREB)");
  assert.equal(taxLabel("tax_withholding_ganancias"), "Ganancias");
  assert.equal(taxLabel("algo_raro"), "Otro impuesto");
});

// ---------- Webhook ----------

test("el webhook de un pago aprobado guarda la comisión, los impuestos y el neto", async () => {
  const purchase = await makePurchase();
  mpHandler = () => ({ body: mpPayment(purchase.paymentGatewayId) });

  const res = await webhook();

  assert.equal(res.status, 200);
  assert.equal((await Purchase.findByPk(purchase.id)).status, "completed");
  const fee = await PaymentFee.findOne({ where: { purchaseId: purchase.id } });
  assert.ok(fee);
  assert.equal(Number(fee.gatewayFee), 761.09);
  assert.equal(Number(fee.taxes), 150);
  assert.equal(Number(fee.netAmount), 9088.91);
  assert.equal(fee.eventId, event.id);
  assert.equal(fee.provider, "mercadopago");
});

test("un webhook repetido actualiza el detalle sin duplicarlo", async () => {
  const purchase = await makePurchase();
  mpHandler = () => ({ body: mpPayment(purchase.paymentGatewayId) });
  await webhook();
  mpHandler = () => ({ body: mpPayment(purchase.paymentGatewayId, { transaction_details: { net_received_amount: 9000 } }) });
  await webhook();

  const fees = await PaymentFee.findAll({ where: { purchaseId: purchase.id } });
  assert.equal(fees.length, 1);
  assert.equal(Number(fees[0].netAmount), 9000);
});

test("si guardar el detalle falla, el pago igual se confirma", async () => {
  const purchase = await makePurchase();
  mpHandler = () => ({ body: mpPayment(purchase.paymentGatewayId) });
  const original = PaymentFee.create;
  const originalError = console.error;
  PaymentFee.create = async () => { throw new Error("base caída"); };
  console.error = () => {};
  try {
    const res = await webhook();
    assert.equal(res.status, 200);
  } finally {
    PaymentFee.create = original;
    console.error = originalError;
  }
  assert.equal((await Purchase.findByPk(purchase.id)).status, "completed");
  assert.equal(await Ticket.count({ where: { purchaseId: purchase.id } }), 1);
});

test("un pago con monto distinto no guarda detalle", async () => {
  const purchase = await makePurchase();
  mpHandler = () => ({ body: mpPayment(purchase.paymentGatewayId, { transaction_amount: 10 }) });
  const originalError = console.error;
  console.error = () => {};
  try { await webhook(); } finally { console.error = originalError; }
  assert.equal(await PaymentFee.count(), 0);
});

// ---------- Panel ----------

test("resumen del evento: suma solo compras pagas con detalle e informa las que faltan", async () => {
  const a = await makePurchase();
  mpHandler = () => ({ body: mpPayment(a.paymentGatewayId) });
  await webhook();
  await makePurchase({ status: "completed" }); // paga, sin detalle
  await makePurchase({ status: "completed", totalPrice: 0, courtesy: true }); // cortesía: no cuenta

  const res = await call("GET", `/api/purchases/event/${event.id}/payment-fees`, organizer);

  assert.equal(res.status, 200);
  assert.equal(res.body.paidPurchases, 2);
  assert.equal(res.body.withDetail, 1);
  assert.equal(res.body.missing, 1);
  assert.equal(res.body.gross, 10000);
  assert.equal(res.body.gatewayFee, 761.09);
  assert.equal(res.body.taxes, 150);
  assert.equal(res.body.net, 9088.91);
  assert.equal(res.body.deductedPercent, 9.11);
  assert.deepEqual(res.body.taxBreakdown, [{ label: "Ingresos Brutos", amount: 150 }]);
  assert.deepEqual(res.body.byMethod, [{ type: "credit_card", payments: 1, gross: 10000, deducted: 911.09 }]);
});

test("resumen por medio de pago: agrupa por tipo y ordena por lo cobrado", async () => {
  const pay = async (over) => {
    const p = await makePurchase();
    mpHandler = () => ({ body: mpPayment(p.paymentGatewayId, over) });
    await webhook();
  };
  await pay({ payment_method_id: "account_money", payment_type_id: "account_money" });
  await pay({ payment_method_id: "account_money", payment_type_id: "account_money" });
  await pay({ payment_method_id: "debvisa", payment_type_id: "debit_card" });

  const res = await call("GET", `/api/purchases/event/${event.id}/payment-fees`, admin);
  assert.deepEqual(res.body.byMethod.map((m) => [m.type, m.payments, m.gross]), [
    ["account_money", 2, 20000],
    ["debit_card", 1, 10000],
  ]);
});

test("una compra devuelta deja de sumar al resumen", async () => {
  const a = await makePurchase();
  mpHandler = () => ({ body: mpPayment(a.paymentGatewayId) });
  await webhook();
  await Purchase.update({ status: "refunded" }, { where: { id: a.id } });

  const res = await call("GET", `/api/purchases/event/${event.id}/payment-fees`, admin);
  assert.equal(res.body.withDetail, 0);
  assert.equal(res.body.gross, 0);
});

test("resumen por cuenta: activa primero, desactivada, token general y cuenta borrada, sin exponer tokens", async () => {
  const OLD_TOKEN = "APP_USR-cuenta-vieja-2222222222";
  const old = await PaymentAccount.create({ name: "Cuenta vieja", accessToken: encrypt(OLD_TOKEN), tokenHint: "2222", eventId: event.id });
  const gone = await PaymentAccount.create({ name: "Borrada", accessToken: encrypt("APP_USR-borrada-3333"), tokenHint: "3333", eventId: event.id });
  await event.update({ paymentAccountId: account.id });
  try {
    const IIBB = "Ingresos Brutos (SIRTAC · no inscripto · Buenos Aires)";
    const breakdown = {
      grossAmount: 10000, gatewayFee: 799, financingFee: 0, taxes: 300, netAmount: 8901,
      details: [
        { label: "Comisión de Mercado Pago", name: "mercadopago_fee", amount: 799 },
        { label: IIBB, name: "tax_withholding_sirtac_noinsc-buenos_aires", amount: 300 },
      ],
    };
    const seedPaid = async (accountId, n) => {
      for (let i = 0; i < n; i++) {
        const p = await makePurchase({ status: "completed", accountId });
        await PaymentFee.create({ ...breakdown, purchaseId: p.id, eventId: event.id, provider: "mercadopago" });
      }
    };
    await seedPaid(old.id, 3);
    await seedPaid(account.id, 1);
    await seedPaid(null, 1);
    await seedPaid(gone.id, 1);
    await gone.destroy();

    const res = await call("GET", `/api/purchases/event/${event.id}/payment-fees`, organizer);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.byAccount.map((a) => [a.kind, a.name, a.tokenHint, a.active, a.payments, a.gross, a.net]), [
      ["account", "Cuenta", "1111", true, 1, 10000, 8901],
      ["account", "Cuenta vieja", "2222", false, 3, 30000, 26703],
      ["general", null, null, false, 1, 10000, 8901],
      ["deleted", null, null, false, 1, 10000, 8901],
    ]);
    // Descuentos separados por concepto en cada cuenta
    const oldRow = res.body.byAccount[1];
    assert.equal(oldRow.gatewayFee, 2397);
    assert.equal(oldRow.financingFee, 0);
    assert.deepEqual(oldRow.taxes, [{ label: IIBB, amount: 900 }]);
    const body = JSON.stringify(res.body);
    assert.ok(!body.includes(OLD_TOKEN) && !body.includes(TOKEN) && !body.includes("accessToken"), "nunca sale un token");
  } finally {
    await event.update({ paymentAccountId: null });
    await old.destroy();
  }
});

test("traer detalle: cada compra se consulta con el token de la cuenta que la cobró, aunque esté desactivada", async () => {
  const OLD_TOKEN = "APP_USR-cuenta-desactivada-4444";
  const old = await PaymentAccount.create({ name: "Vieja", accessToken: encrypt(OLD_TOKEN), tokenHint: "4444", eventId: event.id });
  await event.update({ paymentAccountId: account.id }); // la activa es otra
  try {
    const p = await makePurchase({ status: "completed", accountId: old.id });
    const seen = [];
    mpHandler = (url, options) => {
      seen.push(options.headers.Authorization);
      return { body: { results: [mpPayment(new URL(url).searchParams.get("external_reference"))] } };
    };
    const res = await call("POST", `/api/purchases/event/${event.id}/payment-fees/sync`, admin, {});
    assert.equal(res.body.updated, 1);
    assert.deepEqual(seen, [`Bearer ${OLD_TOKEN}`]);
    assert.equal(await PaymentFee.count({ where: { purchaseId: p.id } }), 1);
  } finally {
    await event.update({ paymentAccountId: null });
    await old.destroy();
  }
});

test("traer detalle: busca en Mercado Pago las compras pagas que no lo tienen", async () => {
  const paid = await makePurchase({ status: "completed" });
  const unknown = await makePurchase({ status: "completed" });
  mpHandler = (url) => {
    const ref = new URL(url).searchParams.get("external_reference");
    return { body: { results: ref === paid.paymentGatewayId ? [mpPayment(ref, { status: "rejected", id: 1 }), mpPayment(ref)] : [] } };
  };

  const res = await call("POST", `/api/purchases/event/${event.id}/payment-fees/sync`, admin);

  assert.equal(res.status, 200);
  assert.equal(res.body.updated, 1);
  assert.equal(res.body.notFound, 1);
  assert.ok(mpCalls.every((u) => u.includes("/v1/payments/search?")));
  assert.equal(Number((await PaymentFee.findOne({ where: { purchaseId: paid.id } })).netAmount), 9088.91);
  assert.equal(await PaymentFee.count({ where: { purchaseId: unknown.id } }), 0);
});

test("traer detalle: las que Mercado Pago no encuentra no frenan al resto (skip)", async () => {
  const lost = [];
  for (let i = 0; i < 26; i++) lost.push(await makePurchase({ status: "completed" }));
  const found = await makePurchase({ status: "completed" }); // la más nueva: queda última
  mpHandler = (url) => {
    const ref = new URL(url).searchParams.get("external_reference");
    return { body: { results: ref === found.paymentGatewayId ? [mpPayment(ref)] : [] } };
  };

  const first = await call("POST", `/api/purchases/event/${event.id}/payment-fees/sync`, admin, {});
  assert.deepEqual([first.body.updated, first.body.notFound, first.body.remaining], [0, 25, 2]);
  const second = await call("POST", `/api/purchases/event/${event.id}/payment-fees/sync`, admin, { skip: 25 });
  assert.deepEqual([second.body.updated, second.body.notFound, second.body.remaining], [1, 1, 0]);
  assert.equal(await PaymentFee.count({ where: { purchaseId: found.id } }), 1);
});

test("la lista de compradores trae el detalle de cada compra", async () => {
  const a = await makePurchase();
  mpHandler = () => ({ body: mpPayment(a.paymentGatewayId) });
  await webhook();

  const res = await call("POST", `/api/purchases/event/${event.id}/list`, organizer, { status: "completed" });
  assert.equal(res.status, 200);
  const row = res.body.purchases.find((p) => p.id === a.id);
  assert.equal(Number(row.fee.netAmount), 9088.91);
  assert.equal(row.fee.details.length, 2);
});

test("el organizador de otro evento no ve ni trae el detalle", async () => {
  assert.equal((await call("GET", `/api/purchases/event/${event.id}/payment-fees`, outsider)).status, 403);
  assert.equal((await call("POST", `/api/purchases/event/${event.id}/payment-fees/sync`, outsider)).status, 403);
  assert.equal((await call("GET", `/api/purchases/event/${event.id}/payment-fees`, null)).status, 401);
});

// Contador del vencimiento de los tokens de Mercado Pago. SQLite en memoria; no consulta a
// Mercado Pago
const h = require("../testHelpers/buyersHarness");
process.env.PAYMENT_ACCOUNTS_KEY = "clave-de-prueba-para-cifrar-cuentas";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

const PaymentAccount = require("../models/PaymentAccount");
const AuditLog = require("../models/AuditLog");
const { encrypt } = require("../utils/secrets");
const { tokenExpiry, parseExpiresOn } = require("../utils/paymentAccounts");

const { as, ok } = h;

before(h.start);
after(h.stop);

const accountFor = (event, extra = {}) =>
  PaymentAccount.create({
    name: "Cuenta", accessToken: encrypt("APP_USR-token-de-prueba-1234"), tokenHint: "1234",
    eventId: event.id, ...extra,
  });

test("sin fecha cargada se estima en 180 días desde la carga, en hora de Argentina", () => {
  // 02:00 UTC del 2 de enero es 1 de enero en Argentina
  const account = { createdAt: new Date("2026-01-02T02:00:00Z"), expiresOn: null };
  assert.deepEqual(tokenExpiry(account, new Date("2026-01-02T02:30:00Z")), {
    date: "2026-06-30", estimated: true, daysLeft: 180,
  });
  assert.equal(tokenExpiry(account, new Date("2026-07-01T02:59:00Z")).daysLeft, 0, "último día");
  assert.equal(tokenExpiry(account, new Date("2026-07-01T03:00:00Z")).daysLeft, -1);
});

test("la fecha cargada reemplaza a la estimación", () => {
  const account = { createdAt: new Date("2026-01-01T12:00:00Z"), expiresOn: "2026-03-10" };
  assert.deepEqual(tokenExpiry(account, new Date("2026-03-01T12:00:00Z")), {
    date: "2026-03-10", estimated: false, daysLeft: 9,
  });
});

test("fechas aceptadas y rechazadas", () => {
  assert.deepEqual(parseExpiresOn(undefined), {});
  assert.deepEqual(parseExpiresOn(null), { expiresOn: null });
  assert.deepEqual(parseExpiresOn(""), { expiresOn: null });
  assert.deepEqual(parseExpiresOn("2028-02-29"), { expiresOn: "2028-02-29" });
  for (const bad of ["2027-02-29", "2027-13-01", "27-01-01", "01/02/2027", "1999-01-01", 20270101, {}]) {
    assert.ok(parseExpiresOn(bad).error, String(bad));
  }
});

test("API: el panel recibe el contador, sin el token, y la fecha la cambia solo quien maneja el evento", async () => {
  const event = await h.newEvent([["General"]], { organizerId: h.users.orgA.id });
  const account = await accountFor(event);
  await event.update({ paymentAccountId: account.id });
  const base = `/api/organizer/events/${event.id}/payments`;
  const url = `${base}/accounts/${account.id}/expiry`;

  let [shown] = ok(await as("orgA", "GET", base)).accounts;
  assert.deepEqual([shown.expiresOn, shown.expiry.estimated, shown.expiry.daysLeft], [null, true, 180]);

  const saved = ok(await as("orgA", "PUT", url, { expiresOn: "2090-01-01" })).account;
  assert.deepEqual([saved.expiresOn, saved.expiry.estimated], ["2090-01-01", false]);
  assert.ok(!("accessToken" in saved));
  const mine = ok(await as("orgA", "GET", "/api/organizer/events")).events.find((e) => e.id === event.id);
  assert.equal(mine.tokenExpiry.date, "2090-01-01");
  assert.ok(!JSON.stringify(mine).includes("APP_USR"));
  const publicEvent = ok(await h.call("GET", `/api/events/${event.id}`)).event;
  assert.ok(!("tokenExpiry" in publicEvent) && !("paymentAccountId" in publicEvent));

  for (const bad of [{ expiresOn: "ayer" }, {}]) {
    assert.equal((await as("orgA", "PUT", url, bad)).status, 400);
  }
  assert.equal((await as("orgB", "PUT", url, { expiresOn: "2090-02-02" })).status, 403);
  assert.equal((await as("staff", "PUT", url, { expiresOn: "2090-02-02" })).status, 403);
  // La cuenta de otro evento no se toca desde este
  const other = await h.newEvent();
  const foreign = await accountFor(other);
  assert.equal(
    (await as("admin", "PUT", `${base}/accounts/${foreign.id}/expiry`, { expiresOn: "2090-02-02" })).status,
    404
  );
  ok(await as("admin", "PUT", url, { expiresOn: null }));
  [shown] = ok(await as("orgA", "GET", base)).accounts;
  assert.equal(shown.expiry.estimated, true);
  assert.equal(await AuditLog.count({ where: { action: "PAYMENT_ACCOUNT_EXPIRY", entityId: account.id } }), 2);
});

test("un token vencido no frena la venta con la pasarela simulada: el contador solo informa", async () => {
  const event = await h.newEvent();
  const account = await accountFor(event, { expiresOn: "2020-01-01" });
  await event.update({ paymentAccountId: account.id });
  await h.checkout(event, { items: [h.item(event.lots[0], 1)] });
});

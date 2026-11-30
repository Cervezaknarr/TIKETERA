// Verifica el email de entradas sin enviarlo: se intercepta el fetch a la API de Resend
process.env.RESEND_API_KEY = "re_test_key";
process.env.RESEND_FROM = "Ticketera <entradas@test.com>";
process.env.FRONTEND_URL = "https://ticketera.test";

const { test } = require("node:test");
const assert = require("node:assert/strict");

const requests = [];
globalThis.fetch = async (url, options) => {
  requests.push({ url: String(url), body: JSON.parse(options.body) });
  return new Response(JSON.stringify({ id: "email_123" }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
};

const { sendTicketsEmail } = require("../utils/mailer");

test("arma el email con un QR inline y el código de cada entrada", async () => {
  const sent = await sendTicketsEmail({
    purchase: {
      buyerName: "Juan <b>",
      buyerEmail: "juan@test.com",
      accessToken: "abc123",
    },
    event: { title: "Fiesta", date: new Date(), location: "Salón" },
    tickets: [{ code: "AAAAA-11111" }, { code: "BBBBB-22222" }],
  });

  assert.equal(sent, true);
  assert.equal(requests.length, 1);
  const { url, body } = requests[0];
  assert.match(url, /api\.resend\.com\/emails/);
  assert.equal(body.to, "juan@test.com");
  assert.equal(body.from, "Ticketera <entradas@test.com>");
  assert.equal(body.subject, "Tus entradas para Fiesta");
  assert.equal(body.attachments.length, 2);
  assert.equal(body.attachments[0].content_id, "qr-1");
  assert.match(body.html, /cid:qr-1/);
  assert.match(body.html, /cid:qr-2/);
  assert.match(body.html, /AAAAA-11111/);
  assert.match(body.html, /BBBBB-22222/);
  assert.match(body.html, /https:\/\/ticketera\.test\/#\/entradas\/abc123/);
  assert.match(body.html, /Juan &lt;b&gt;/); // el nombre se escapa
});

const parkingData = (extra = {}) => ({
  purchase: { buyerName: "Ana", buyerEmail: "ana@test.com", accessToken: "tok", lotName: "1× VIP, 1× Playa" },
  event: { title: "Fiesta", date: new Date(), location: "Salón", parkingDoorPrice: "20000.00" },
  tickets: [{ code: "AAAAA-11111", lotName: "VIP" }],
  passes: [{ code: "PPPPP-22222", lotName: "Playa", holderName: "Eva <i>", plate: "AB123CD" }],
  ...extra,
});

test("entradas y estacionamiento salen en dos emails distintos, cada uno con lo suyo", async () => {
  requests.length = 0;
  assert.equal(await sendTicketsEmail(parkingData()), true);
  assert.equal(requests.length, 2);
  const [entry, parking] = requests.map((r) => r.body);

  assert.equal(entry.subject, "Tus entradas para Fiesta");
  assert.match(entry.html, /\(VIP\)/);
  assert.match(entry.html, /estacionamiento te llega en un email aparte/);
  assert.doesNotMatch(entry.html, /PPPPP-22222|AB123CD|Playa/);
  assert.deepEqual(entry.attachments.map((a) => a.content_id), ["qr-1"]);

  assert.match(parking.subject, /Estacionamiento para Fiesta \(no incluye la entrada\)/);
  for (const text of [
    "ESTACIONAMIENTO", "No incluye la entrada al evento.", "PATENTE", "AB123CD", "PPPPP-22222",
    "un solo ingreso", "otro auto", "apellido o patente", "$20.000", "entradas te llegan en un email aparte",
  ]) {
    assert.ok(parking.html.includes(text), text);
  }
  assert.match(parking.html, /Eva &lt;i&gt;/);
  assert.doesNotMatch(parking.html, /AAAAA-11111/);
  assert.deepEqual(parking.attachments.map((a) => a.content_id), ["parking-1"]);
});

test("solo estacionamiento: un email, sin aviso en puerta si el evento no tiene precio", async () => {
  requests.length = 0;
  const data = parkingData({ tickets: [] });
  data.event.parkingDoorPrice = null;
  await sendTicketsEmail(data);
  assert.equal(requests.length, 1);
  const { subject, html } = requests[0].body;
  assert.match(subject, /Estacionamiento/);
  assert.doesNotMatch(html, /en puerta sale|email aparte/);
});

test("la hora del evento va en 24 horas y en hora de Argentina", async () => {
  requests.length = 0;
  const data = parkingData();
  data.event.date = new Date("2026-12-30T21:47:00Z"); // 18:47 en Argentina
  await sendTicketsEmail(data);
  for (const { body } of requests) assert.match(body.html, /30 de diciembre de 2026.{0,6}18:47 hs/);
});

test("el precio en puerta va destacado en el email del estacionamiento, una sola vez", async () => {
  requests.length = 0;
  await sendTicketsEmail(parkingData());
  const [entry, parking] = requests.map((r) => r.body.html);
  assert.equal(parking.split("en puerta sale $20.000").length - 1, 1);
  assert.ok(parking.indexOf("en puerta sale") < parking.indexOf("cid:parking-1"), "antes del QR");
  assert.doesNotMatch(entry, /en puerta sale/);
});
